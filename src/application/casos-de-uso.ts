import { NOME_DE_ALUNO_REMOVIDO } from './autenticacao.js';
import { cancelarAula, reservarAula } from '../domain/agenda.js';
import {
  AlunoNaoEncontrado,
  AulaJaCancelada,
  AulaNaoEncontrada,
  ChaveDeIdempotenciaInvalida,
  ConflitoDeIdempotencia,
  HorarioComAulaReservada,
  HorarioForaDaGrade,
  HorarioIndisponivel,
  HorarioOcupado,
  RetiradaNoPassado,
  SaldoInsuficiente,
} from '../domain/erros.js';
import { ehHoraCheia, intervaloDoDia } from '../domain/horario.js';
import { horariosLivres } from '../domain/horarios-livres.js';
import type { PoliticaDeCancelamento } from '../domain/politica-cancelamento.js';
import type { Armazenamento } from '../domain/repositorios.js';
import type { Aluno, Aula, MovimentacaoDeCredito, Pacote } from '../domain/tipos.js';

const MS_POR_HORA = 3_600_000;

export interface Dependencias {
  repositorios: Armazenamento;
  duracaoAulaMinutos: number;
  politica: PoliticaDeCancelamento;
  /** Por quantas horas uma `Idempotency-Key` de reserva fica salva (padrão: 24 h). */
  idempotenciaDuracaoHoras?: number;
  /** Relógio e gerador de id injetados: os testes controlam o tempo e os ids. */
  agora: () => Date;
  gerarId: () => string;
}

export interface CasosDeUso {
  /**
   * Alunos em ordem de nome, com o e-mail da conta (nulo se o aluno não tem conta) e o saldo
   * do pacote (zero se nunca recebeu crédito).
   */
  listarAlunos(): Promise<Array<Aluno & { email: string | null; saldo: number }>>;
  registrarPacote(alunoId: string, quantidade: number): Promise<Pacote>;
  publicarDisponibilidade(inicios: readonly Date[]): Promise<void>;
  /**
   * Retira um horário publicado (futuro). Se há aula reservada nele, só retira com
   * `cancelarAula: true`: a aula é cancelada e o crédito volta ao aluno, qualquer que
   * seja a antecedência (R6 não se aplica: quem desistiu foi o instrutor).
   */
  retirarDisponibilidade(
    inicio: Date,
    opcoes?: { cancelarAula?: boolean },
  ): Promise<{ aulaCancelada: Aula | null }>;
  consultarHorariosLivres(data: string): Promise<Date[]>;
  reservarAula(
    alunoId: string,
    inicio: Date,
    opcoes?: { idempotencia?: { usuarioId: string; chave: string } },
  ): Promise<{ aula: Aula; pacote: Pacote }>;
  /** Remove chaves de idempotência vencidas. Devolve quantas removeu. */
  limparChavesDeIdempotenciaExpiradas(): Promise<number>;
  consultarAgenda(data: string): Promise<Aula[]>;
  /** As aulas do aluno (qualquer status, em ordem de início) e o saldo do pacote. */
  aulasDoAluno(alunoId: string): Promise<{ saldo: number; aulas: Aula[] }>;
  /** Saldo atual e movimentações de crédito do aluno (mais recentes primeiro). */
  extratoDoAluno(
    alunoId: string,
  ): Promise<{ saldo: number; movimentacoes: MovimentacaoDeCredito[] }>;
  /**
   * Com `solicitante`, só cancela se a aula é desse aluno; a de outro aluno responde
   * "não encontrada", para não revelar que ela existe. Sem ele (instrutor), cancela qualquer uma.
   */
  cancelarAula(
    aulaId: string,
    solicitante?: { alunoId: string },
  ): Promise<{ aula: Aula; pacote: Pacote; creditoDevolvido: boolean }>;
}

/**
 * Orquestra o fluxo principal: busca os dados nos repositórios, chama as funções
 * puras do domínio e persiste o resultado. As regras ficam no domínio, não aqui.
 *
 * Ler, validar e gravar são passos separados, então duas requisições simultâneas podem
 * passar juntas pela checagem do domínio, que valida um retrato já lido. Por isso a
 * gravação reaplica cada condição de forma atômica no armazenamento (ADR 0002):
 * `aulas.salvar` recusa o segundo horário (R3), `pacotes.debitar` recusa o débito sem
 * saldo (R5) e `aulas.cancelar` recusa o segundo cancelamento (R6). Aula e pacote são
 * gravados na mesma transação: se uma gravação falha, a outra é desfeita.
 */
export function criarCasosDeUso(dep: Dependencias): CasosDeUso {
  const { repositorios: repos } = dep;
  const idempotenciaDuracaoHoras = dep.idempotenciaDuracaoHoras ?? 24;

  const ehRemovido = (aluno: Aluno, temConta: boolean) =>
    aluno.nome === NOME_DE_ALUNO_REMOVIDO && !temConta;

  async function exigirAluno(alunoId: string): Promise<Aluno> {
    const aluno = await repos.alunos.buscarPorId(alunoId);
    if (!aluno) throw new AlunoNaoEncontrado();
    if (aluno.nome === NOME_DE_ALUNO_REMOVIDO && !(await repos.usuarios.buscarPorAluno(aluno.id))) {
      throw new AlunoNaoEncontrado();
    }
    return aluno;
  }

  async function pacoteDoAluno(alunoId: string, pacotes = repos.pacotes): Promise<Pacote> {
    return (await pacotes.buscarPorAluno(alunoId)) ?? { alunoId, saldo: 0 };
  }

  return {
    async listarAlunos() {
      // Três consultas para a lista inteira, não uma por aluno.
      const [alunos, contas, pacotes] = await Promise.all([
        repos.alunos.listar(),
        repos.usuarios.listarPorPapel('aluno'),
        repos.pacotes.listar(),
      ]);
      const emailPorAluno = new Map(contas.map((conta) => [conta.alunoId, conta.email]));
      const saldoPorAluno = new Map(pacotes.map((pacote) => [pacote.alunoId, pacote.saldo]));
      return alunos
        .filter((aluno) => !ehRemovido(aluno, emailPorAluno.has(aluno.id)))
        .map((aluno) => ({
          ...aluno,
          email: emailPorAluno.get(aluno.id) ?? null,
          saldo: saldoPorAluno.get(aluno.id) ?? 0,
        }));
    },

    async registrarPacote(alunoId, quantidade) {
      await exigirAluno(alunoId);
      return repos.emTransacao(async (tx) => {
        const pacote = await tx.pacotes.creditar(alunoId, quantidade);
        await tx.movimentacoes.registrar({
          id: dep.gerarId(),
          alunoId,
          tipo: 'compra',
          delta: quantidade,
          saldoApos: pacote.saldo,
          aulaId: null,
          ocorridaEm: dep.agora(),
        });
        return pacote;
      });
    },

    async publicarDisponibilidade(inicios) {
      // R1 vale já na publicação: o instrutor não publica horário fora da grade.
      if (!inicios.every(ehHoraCheia)) throw new HorarioForaDaGrade();
      await repos.disponibilidade.publicar(inicios);
    },

    async retirarDisponibilidade(inicio, opcoes = {}) {
      if (inicio.getTime() <= dep.agora().getTime()) throw new RetiradaNoPassado();

      return repos.emTransacao(async (tx) => {
        // Apagar primeiro e só então procurar a aula: o DELETE espera uma reserva em
        // andamento terminar (ela travou o horário), então a busca abaixo já a enxerga.
        if (!(await tx.disponibilidade.retirar(inicio))) throw new HorarioIndisponivel();

        const aulas = await tx.aulas.listarEntre(inicio, new Date(inicio.getTime() + 1));
        const aula = aulas.find((a) => a.status === 'reservada');
        if (!aula) return { aulaCancelada: null };

        // Lançar desfaz a retirada: sem confirmação, nada muda.
        if (!opcoes.cancelarAula) throw new HorarioComAulaReservada();

        // Se o próprio aluno cancelou no meio do caminho, o crédito já foi tratado por R6.
        if (!(await tx.aulas.cancelar(aula.id))) return { aulaCancelada: null };
        // Quem desistiu do horário foi o instrutor: o crédito volta sempre, sem R6.
        const pacote = await tx.pacotes.creditar(aula.alunoId, 1);
        await tx.movimentacoes.registrar({
          id: dep.gerarId(),
          alunoId: aula.alunoId,
          tipo: 'devolucao',
          delta: 1,
          saldoApos: pacote.saldo,
          aulaId: aula.id,
          ocorridaEm: dep.agora(),
        });
        return { aulaCancelada: { ...aula, status: 'cancelada' as const } };
      });
    },

    async consultarHorariosLivres(data) {
      const { de, ate } = intervaloDoDia(data);
      const [publicados, aulas] = await Promise.all([
        repos.disponibilidade.listarEntre(de, ate),
        repos.aulas.listarEntre(de, ate),
      ]);
      return horariosLivres(publicados, aulas, dep.agora());
    },

    async reservarAula(alunoId, inicio, opcoes) {
      let idem: { usuarioId: string; chave: string; pedidoHash: string } | undefined;
      if (opcoes?.idempotencia) {
        const chave = opcoes.idempotencia.chave.trim();
        if (chave.length === 0) throw new ChaveDeIdempotenciaInvalida();
        idem = {
          usuarioId: opcoes.idempotencia.usuarioId,
          chave,
          pedidoHash: `${alunoId}:${inicio.toISOString()}`,
        };
        const existente = await repos.idempotencia.buscar(idem.usuarioId, idem.chave, dep.agora());
        if (existente) {
          if (existente.pedidoHash !== idem.pedidoHash) throw new ConflitoDeIdempotencia();
          return { aula: existente.aula, pacote: existente.pacote };
        }
      }

      await exigirAluno(alunoId);
      const [disponibilidade, aulasReservadas, pacote] = await Promise.all([
        repos.disponibilidade.listarEntre(inicio, new Date(inicio.getTime() + MS_POR_HORA)),
        repos.aulas.listarEntre(inicio, new Date(inicio.getTime() + MS_POR_HORA)),
        pacoteDoAluno(alunoId),
      ]);

      // Valida R1 a R5 no retrato lido: no caso comum, dá o erro certo antes de gravar.
      const { aula } = reservarAula(
        {
          id: dep.gerarId(),
          alunoId,
          inicio,
          disponibilidade,
          aulasReservadas,
          pacote,
          agora: dep.agora(),
        },
        { duracaoAulaMinutos: dep.duracaoAulaMinutos },
      );

      // O saldo devolvido é o que o armazenamento debitou, não o calculado sobre o retrato.
      try {
        return await repos.emTransacao(async (tx) => {
          // R4 de novo, agora travando o horário: o instrutor pode tê-lo retirado depois da
          // leitura acima, e não pode retirá-lo enquanto esta reserva não termina.
          if (!(await tx.disponibilidade.travar(inicio))) throw new HorarioIndisponivel();
          await tx.aulas.salvar(aula);
          const pacoteAtualizado = await tx.pacotes.debitar(alunoId);
          const agora = dep.agora();
          await tx.movimentacoes.registrar({
            id: dep.gerarId(),
            alunoId,
            tipo: 'reserva',
            delta: -1,
            saldoApos: pacoteAtualizado.saldo,
            aulaId: aula.id,
            ocorridaEm: agora,
          });
          if (idem) {
            await tx.idempotencia.salvar(
              {
                usuarioId: idem.usuarioId,
                chave: idem.chave,
                pedidoHash: idem.pedidoHash,
                aula,
                pacote: pacoteAtualizado,
                expiraEm: new Date(agora.getTime() + idempotenciaDuracaoHoras * MS_POR_HORA),
              },
              agora,
            );
          }
          return { aula, pacote: pacoteAtualizado };
        });
      } catch (erro) {
        // Duas requisições simultâneas com a mesma Idempotency-Key: a primeira venceu e
        // gravou o registro; a segunda (que falhou por unicidade ou saldo) devolve o mesmo
        // resultado se o pedido for idêntico, ou 409 se o pedido for diferente (ADR 0011).
        if (
          idem &&
          (erro instanceof ConflitoDeIdempotencia ||
            erro instanceof HorarioOcupado ||
            erro instanceof SaldoInsuficiente)
        ) {
          const existente = await repos.idempotencia.buscar(idem.usuarioId, idem.chave, dep.agora());
          if (existente) {
            if (existente.pedidoHash !== idem.pedidoHash) throw new ConflitoDeIdempotencia();
            return { aula: existente.aula, pacote: existente.pacote };
          }
        }
        throw erro;
      }
    },

    limparChavesDeIdempotenciaExpiradas: () => repos.idempotencia.removerExpiradas(dep.agora()),

    async aulasDoAluno(alunoId) {
      const [pacote, aulas] = await Promise.all([
        pacoteDoAluno(alunoId),
        repos.aulas.listarDoAluno(alunoId),
      ]);
      return { saldo: pacote.saldo, aulas };
    },

    async extratoDoAluno(alunoId) {
      if (!(await repos.alunos.buscarPorId(alunoId))) throw new AlunoNaoEncontrado();
      const [pacote, movimentacoes] = await Promise.all([
        pacoteDoAluno(alunoId),
        repos.movimentacoes.listarDoAluno(alunoId),
      ]);
      return { saldo: pacote.saldo, movimentacoes };
    },

    async consultarAgenda(data) {
      const { de, ate } = intervaloDoDia(data);
      const aulas = await repos.aulas.listarEntre(de, ate);
      return aulas
        .filter((a) => a.status === 'reservada')
        .sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
    },

    async cancelarAula(aulaId, solicitante) {
      const aula = await repos.aulas.buscarPorId(aulaId);
      if (!aula) throw new AulaNaoEncontrada();
      if (solicitante && solicitante.alunoId !== aula.alunoId) throw new AulaNaoEncontrada();

      const { aula: cancelada, creditoDevolvido } = cancelarAula(
        { aula, pacote: await pacoteDoAluno(aula.alunoId), agora: dep.agora() },
        dep.politica,
      );

      return repos.emTransacao(async (tx) => {
        // Outro cancelamento pode ter chegado depois da leitura acima: só quem de fato
        // muda o status devolve o crédito.
        if (!(await tx.aulas.cancelar(aula.id))) throw new AulaJaCancelada();
        const pacote = creditoDevolvido
          ? await tx.pacotes.creditar(aula.alunoId, 1)
          : await pacoteDoAluno(aula.alunoId, tx.pacotes);
        await tx.movimentacoes.registrar({
          id: dep.gerarId(),
          alunoId: aula.alunoId,
          tipo: creditoDevolvido ? 'devolucao' : 'consumo',
          delta: creditoDevolvido ? 1 : 0,
          saldoApos: pacote.saldo,
          aulaId: aula.id,
          ocorridaEm: dep.agora(),
        });
        return { aula: cancelada, pacote, creditoDevolvido };
      });
    },
  };
}
