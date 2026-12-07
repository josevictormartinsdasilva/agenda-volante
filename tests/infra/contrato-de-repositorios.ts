import { beforeEach, describe, expect, it } from 'vitest';
import {
  ConflitoDeIdempotencia,
  EmailJaCadastrado,
  HorarioOcupado,
  SaldoInsuficiente,
} from '../../src/domain/erros.js';
import type { Armazenamento } from '../../src/domain/repositorios.js';
import type { Aula, Usuario } from '../../src/domain/tipos.js';

const H10 = new Date('2026-11-20T13:00:00.000Z');
const H11 = new Date('2026-11-20T14:00:00.000Z');
const H12 = new Date('2026-11-20T15:00:00.000Z');

const CONTA_DA_ANA: Usuario = {
  id: 'u-ana',
  email: 'ana@exemplo.com',
  senhaHash: 'hash-qualquer',
  papel: 'aluno',
  alunoId: 'ana',
};
const CONTA_DO_INSTRUTOR: Usuario = {
  id: 'u-instrutor',
  email: 'instrutor@exemplo.com',
  senhaHash: 'outro-hash',
  papel: 'instrutor',
  alunoId: null,
};

function aula(id: string, inicio: Date, status: Aula['status'] = 'reservada'): Aula {
  return { id, alunoId: 'ana', inicio, fim: new Date(inicio.getTime() + 50 * 60_000), status };
}

/**
 * Contrato que toda implementação de `Repositorios` precisa cumprir. Roda contra a
 * versão em memória (sempre) e contra o Postgres (quando há banco de teste), então
 * trocar uma pela outra não muda o comportamento que os casos de uso enxergam.
 */
export function contratoDeRepositorios(
  nome: string,
  criar: () => Promise<Armazenamento>,
  opcoes: { pular?: boolean } = {},
): void {
  describe.skipIf(opcoes.pular)(`contrato dos repositórios: ${nome}`, () => {
    let repos: Armazenamento;

    beforeEach(async () => {
      repos = await criar();
      await repos.alunos.salvar({ id: 'ana', nome: 'Ana' });
    });

    it('aluno: guarda e busca por id; id desconhecido devolve undefined', async () => {
      expect(await repos.alunos.buscarPorId('ana')).toEqual({ id: 'ana', nome: 'Ana' });
      expect(await repos.alunos.buscarPorId('fantasma')).toBeUndefined();
    });

    it('aluno: lista todos em ordem de nome', async () => {
      await repos.alunos.salvar({ id: 'zeca', nome: 'Zeca' });
      await repos.alunos.salvar({ id: 'bia', nome: 'Bia' });

      expect((await repos.alunos.listar()).map((a) => a.nome)).toEqual(['Ana', 'Bia', 'Zeca']);
    });

    it('usuário: guarda, busca por e-mail e lista por papel em ordem de e-mail', async () => {
      await repos.alunos.salvar({ id: 'zeca', nome: 'Zeca' });
      const contaDoZeca: Usuario = {
        id: 'u-zeca',
        email: 'zeca@exemplo.com',
        senhaHash: 'hash-zeca',
        papel: 'aluno',
        alunoId: 'zeca',
      };
      await repos.usuarios.criar(contaDoZeca);
      await repos.usuarios.criar(CONTA_DA_ANA);
      await repos.usuarios.criar(CONTA_DO_INSTRUTOR);

      expect(await repos.usuarios.buscarPorEmail('ana@exemplo.com')).toEqual(CONTA_DA_ANA);
      expect(await repos.usuarios.buscarPorEmail('ninguem@exemplo.com')).toBeUndefined();
      expect(await repos.usuarios.listarPorPapel('aluno')).toEqual([CONTA_DA_ANA, contaDoZeca]);
      expect(await repos.usuarios.listarPorPapel('instrutor')).toEqual([CONTA_DO_INSTRUTOR]);
    });

    it('usuário: recusa um segundo cadastro com o mesmo e-mail', async () => {
      await repos.usuarios.criar(CONTA_DO_INSTRUTOR);

      await expect(
        repos.usuarios.criar({ ...CONTA_DO_INSTRUTOR, id: 'u-outro' }),
      ).rejects.toBeInstanceOf(EmailJaCadastrado);
    });

    it('usuário: de dois cadastros simultâneos com o mesmo e-mail, só um passa', async () => {
      const resultados = await Promise.allSettled([
        repos.usuarios.criar(CONTA_DO_INSTRUTOR),
        repos.usuarios.criar({ ...CONTA_DO_INSTRUTOR, id: 'u-outro' }),
      ]);

      expect(resultados.filter((r) => r.status === 'rejected')).toHaveLength(1);
      expect(await repos.usuarios.listarPorPapel('instrutor')).toHaveLength(1);
    });

    it('transação: conta com e-mail repetido desfaz o aluno gravado junto', async () => {
      await repos.usuarios.criar(CONTA_DA_ANA);

      await expect(
        repos.emTransacao(async (tx) => {
          await tx.alunos.salvar({ id: 'clone', nome: 'Clone' });
          await tx.usuarios.criar({ ...CONTA_DA_ANA, id: 'u-clone', alunoId: 'clone' });
        }),
      ).rejects.toBeInstanceOf(EmailJaCadastrado);

      expect(await repos.alunos.buscarPorId('clone')).toBeUndefined();
    });

    it('sessão: guarda, busca pelo resumo do token e remove (remover de novo não é erro)', async () => {
      await repos.usuarios.criar(CONTA_DA_ANA);
      const sessao = {
        tokenHash: 'resumo-1',
        usuarioId: 'u-ana',
        papel: 'aluno' as const,
        alunoId: 'ana',
        expiraEm: new Date('2026-11-27T12:00:00.000Z'),
      };

      await repos.sessoes.salvar(sessao);
      expect(await repos.sessoes.buscar('resumo-1')).toEqual(sessao);
      expect(await repos.sessoes.buscar('outro-resumo')).toBeUndefined();

      await repos.sessoes.remover('resumo-1');
      await expect(repos.sessoes.remover('resumo-1')).resolves.toBeUndefined();
      expect(await repos.sessoes.buscar('resumo-1')).toBeUndefined();
    });

    it('usuário: busca por id e pelo aluno, troca o hash da senha e remove', async () => {
      await repos.usuarios.criar(CONTA_DA_ANA);
      await repos.usuarios.criar(CONTA_DO_INSTRUTOR);

      expect(await repos.usuarios.buscarPorId('u-ana')).toEqual(CONTA_DA_ANA);
      expect(await repos.usuarios.buscarPorId('fantasma')).toBeUndefined();
      expect(await repos.usuarios.buscarPorAluno('ana')).toEqual(CONTA_DA_ANA);
      expect(await repos.usuarios.buscarPorAluno('sem-conta')).toBeUndefined();

      await repos.usuarios.trocarSenha('u-ana', 'hash-novo');
      expect((await repos.usuarios.buscarPorEmail('ana@exemplo.com'))?.senhaHash).toBe('hash-novo');

      await expect(
        repos.usuarios.trocarEmail('u-ana', 'instrutor@exemplo.com'),
      ).rejects.toBeInstanceOf(EmailJaCadastrado);
      await repos.usuarios.trocarEmail('u-ana', 'ana.nova@exemplo.com');
      expect(await repos.usuarios.buscarPorEmail('ana@exemplo.com')).toBeUndefined();
      expect((await repos.usuarios.buscarPorEmail('ana.nova@exemplo.com'))?.id).toBe('u-ana');
      // Trocar para o mesmo e-mail é idempotente.
      await expect(repos.usuarios.trocarEmail('u-ana', 'ana.nova@exemplo.com')).resolves.toBeUndefined();

      await repos.usuarios.remover('u-ana');
      expect(await repos.usuarios.buscarPorEmail('ana.nova@exemplo.com')).toBeUndefined();
      expect(await repos.usuarios.buscarPorId('u-instrutor')).toEqual(CONTA_DO_INSTRUTOR);
    });

    it('sessão: remove todas as do usuário, menos a indicada, e devolve quantas', async () => {
      await repos.usuarios.criar(CONTA_DA_ANA);
      await repos.usuarios.criar(CONTA_DO_INSTRUTOR);
      const sessao = (tokenHash: string, usuarioId: string) => ({
        tokenHash,
        usuarioId,
        papel: 'aluno' as const,
        alunoId: null,
        expiraEm: new Date('2026-11-27T12:00:00.000Z'),
      });
      for (const s of [sessao('a1', 'u-ana'), sessao('a2', 'u-ana'), sessao('a3', 'u-ana'), sessao('i1', 'u-instrutor')]) {
        await repos.sessoes.salvar(s);
      }

      expect(await repos.sessoes.removerDoUsuario('u-ana', 'a2')).toBe(2);
      expect(await repos.sessoes.buscar('a2')).toBeDefined();
      expect(await repos.sessoes.buscar('i1')).toBeDefined();

      expect(await repos.sessoes.removerDoUsuario('u-ana')).toBe(1);
      expect(await repos.sessoes.buscar('a2')).toBeUndefined();
    });

    it('código de redefinição: busca, consome uma vez só e remove expirados', async () => {
      await repos.usuarios.criar(CONTA_DA_ANA);
      await repos.usuarios.criar(CONTA_DO_INSTRUTOR);
      const agora = new Date('2026-11-16T12:00:00.000Z');
      const daqui1h = new Date('2026-11-16T13:00:00.000Z');
      const daqui2h = new Date('2026-11-16T14:00:00.000Z');
      expect(await repos.codigos.buscar('u-ana')).toBeUndefined();
      await repos.codigos.salvar({ usuarioId: 'u-ana', codigoHash: 'antigo', expiraEm: daqui1h });
      await repos.codigos.salvar({ usuarioId: 'u-ana', codigoHash: 'novo', expiraEm: daqui1h });
      await repos.codigos.salvar({ usuarioId: 'u-instrutor', codigoHash: 'outro', expiraEm: daqui2h });

      expect(await repos.codigos.buscar('u-ana')).toEqual({
        usuarioId: 'u-ana',
        codigoHash: 'novo',
        expiraEm: daqui1h,
      });
      expect(await repos.codigos.consumir('u-ana', 'antigo', agora)).toBe(false); // substituído
      expect(await repos.codigos.consumir('u-ana', 'novo', daqui1h)).toBe(false); // vence no instante
      expect(await repos.codigos.consumir('u-ana', 'novo', agora)).toBe(true);
      expect(await repos.codigos.consumir('u-ana', 'novo', agora)).toBe(false); // já usado
      expect(await repos.codigos.buscar('u-ana')).toBeUndefined();

      await repos.codigos.salvar({ usuarioId: 'u-ana', codigoHash: 'vence', expiraEm: daqui1h });
      expect(await repos.codigos.removerExpirados(daqui1h)).toBe(1);
      expect(await repos.codigos.buscar('u-ana')).toBeUndefined();
      expect(await repos.codigos.buscar('u-instrutor')).toBeDefined();
    });

    it('código de redefinição: de dois consumos simultâneos, só um vale; remover é idempotente', async () => {
      await repos.usuarios.criar(CONTA_DA_ANA);
      const agora = new Date('2026-11-16T12:00:00.000Z');
      await repos.codigos.salvar({
        usuarioId: 'u-ana',
        codigoHash: 'c',
        expiraEm: new Date('2026-11-16T13:00:00.000Z'),
      });

      const consumos = await Promise.all([
        repos.codigos.consumir('u-ana', 'c', agora),
        repos.codigos.consumir('u-ana', 'c', agora),
      ]);
      expect(consumos.filter(Boolean)).toHaveLength(1);

      await repos.codigos.remover('u-ana');
      await expect(repos.codigos.remover('u-ana')).resolves.toBeUndefined();
    });

    it('aula: lista as do aluno, de qualquer status, em ordem de início', async () => {
      await repos.alunos.salvar({ id: 'bia', nome: 'Bia' });
      await repos.aulas.salvar(aula('a3', H12));
      await repos.aulas.salvar(aula('a1', H10, 'cancelada'));
      await repos.aulas.salvar({ ...aula('b1', H11), alunoId: 'bia' });

      const daAna = await repos.aulas.listarDoAluno('ana');

      expect(daAna.map((a) => a.id)).toEqual(['a1', 'a3']);
      expect(await repos.aulas.listarDoAluno('ninguem')).toEqual([]);
    });

    it('sessão: remove as expiradas até o instante dado (inclusive) e devolve quantas', async () => {
      await repos.usuarios.criar(CONTA_DA_ANA);
      const sessao = (tokenHash: string, expiraEm: string) => ({
        tokenHash,
        usuarioId: 'u-ana',
        papel: 'aluno' as const,
        alunoId: 'ana',
        expiraEm: new Date(expiraEm),
      });
      await repos.sessoes.salvar(sessao('vencida', '2026-11-16T11:00:00.000Z'));
      await repos.sessoes.salvar(sessao('vence-agora', '2026-11-16T12:00:00.000Z'));
      await repos.sessoes.salvar(sessao('valida', '2026-11-16T12:00:00.001Z'));

      const removidas = await repos.sessoes.removerExpiradas(new Date('2026-11-16T12:00:00.000Z'));

      expect(removidas).toBe(2);
      expect(await repos.sessoes.buscar('vencida')).toBeUndefined();
      expect(await repos.sessoes.buscar('vence-agora')).toBeUndefined();
      expect(await repos.sessoes.buscar('valida')).toBeDefined();
    });

    it('pacote: creditar cria o pacote e depois soma ao saldo', async () => {
      expect(await repos.pacotes.buscarPorAluno('ana')).toBeUndefined();

      expect(await repos.pacotes.creditar('ana', 5)).toEqual({ alunoId: 'ana', saldo: 5 });
      expect(await repos.pacotes.creditar('ana', 2)).toEqual({ alunoId: 'ana', saldo: 7 });

      expect(await repos.pacotes.buscarPorAluno('ana')).toEqual({ alunoId: 'ana', saldo: 7 });
    });

    it('pacote: lista todos os pacotes', async () => {
      await repos.alunos.salvar({ id: 'bia', nome: 'Bia' });
      await repos.pacotes.creditar('ana', 3);
      await repos.pacotes.creditar('bia', 1);

      const pacotes = await repos.pacotes.listar();

      expect(pacotes.sort((a, b) => a.alunoId.localeCompare(b.alunoId))).toEqual([
        { alunoId: 'ana', saldo: 3 },
        { alunoId: 'bia', saldo: 1 },
      ]);
    });

    it('pacote: remover apaga o pacote do aluno e é idempotente', async () => {
      await repos.pacotes.creditar('ana', 3);

      await repos.pacotes.remover('ana');
      await expect(repos.pacotes.remover('ana')).resolves.toBeUndefined();
      expect(await repos.pacotes.buscarPorAluno('ana')).toBeUndefined();
    });

    it('movimentação: lista só as do aluno, da mais recente para a mais antiga, desempatando por ordem de gravação', async () => {
      await repos.alunos.salvar({ id: 'bia', nome: 'Bia' });
      await repos.aulas.salvar(aula('a1', H10));
      const m1 = {
        id: 'm1',
        alunoId: 'ana',
        tipo: 'compra' as const,
        delta: 5,
        saldoApos: 5,
        aulaId: null,
        ocorridaEm: H10,
      };
      const m2 = {
        id: 'm2',
        alunoId: 'ana',
        tipo: 'reserva' as const,
        delta: -1,
        saldoApos: 4,
        aulaId: 'a1',
        ocorridaEm: H10, // mesmo instante: deve vir antes de m1
      };
      const m3 = {
        id: 'm3',
        alunoId: 'ana',
        tipo: 'devolucao' as const,
        delta: 1,
        saldoApos: 5,
        aulaId: 'a1',
        ocorridaEm: H11,
      };
      const daBia = {
        id: 'm-bia',
        alunoId: 'bia',
        tipo: 'compra' as const,
        delta: 2,
        saldoApos: 2,
        aulaId: null,
        ocorridaEm: H12,
      };
      for (const m of [m1, m2, m3, daBia]) await repos.movimentacoes.registrar(m);

      expect(await repos.movimentacoes.listarDoAluno('ana')).toEqual([m3, m2, m1]);
      expect(await repos.movimentacoes.listarDoAluno('ninguem')).toEqual([]);
    });

    it('transação: desfaz a movimentação quando o trabalho falha depois dela', async () => {
      const falha = new Error('falha no meio');

      await expect(
        repos.emTransacao(async (tx) => {
          await tx.movimentacoes.registrar({
            id: 'm-desfeita',
            alunoId: 'ana',
            tipo: 'compra',
            delta: 3,
            saldoApos: 3,
            aulaId: null,
            ocorridaEm: H10,
          });
          throw falha;
        }),
      ).rejects.toBe(falha);

      expect(await repos.movimentacoes.listarDoAluno('ana')).toEqual([]);
    });

    it('idempotência: salva, busca enquanto válida, recusa duplicada, escopa por usuário e aceita reuso após expirar', async () => {
      await repos.usuarios.criar(CONTA_DA_ANA);
      await repos.usuarios.criar(CONTA_DO_INSTRUTOR);
      const agora = new Date('2026-11-16T12:00:00.000Z');
      const expiraEm = new Date('2026-11-17T12:00:00.000Z');
      const registro = {
        usuarioId: 'u-ana',
        chave: 'chave-1',
        pedidoHash: 'ana:2026-11-20T13:00:00.000Z',
        aula: aula('a1', H10),
        pacote: { alunoId: 'ana', saldo: 4 },
        expiraEm,
      };

      expect(await repos.idempotencia.buscar('u-ana', 'chave-1', agora)).toBeUndefined();
      await repos.idempotencia.salvar(registro, agora);
      expect(await repos.idempotencia.buscar('u-ana', 'chave-1', agora)).toEqual(registro);
      expect(await repos.idempotencia.buscar('u-instrutor', 'chave-1', agora)).toBeUndefined();

      await expect(repos.idempotencia.salvar(registro, agora)).rejects.toBeInstanceOf(
        ConflitoDeIdempotencia,
      );
      // Outro usuário pode usar o mesmo valor de chave sem conflito.
      await expect(
        repos.idempotencia.salvar({ ...registro, usuarioId: 'u-instrutor' }, agora),
      ).resolves.toBeUndefined();

      // Expirada: deixa de aparecer na busca e pode ser substituída por uma nova.
      expect(await repos.idempotencia.buscar('u-ana', 'chave-1', expiraEm)).toBeUndefined();
      const renovada = { ...registro, expiraEm: new Date('2026-11-18T12:00:00.000Z') };
      await repos.idempotencia.salvar(renovada, expiraEm);
      expect(await repos.idempotencia.buscar('u-ana', 'chave-1', expiraEm)).toEqual(renovada);
    });

    it('idempotência: remove expiradas, remove por usuário e desfaz em rollback', async () => {
      await repos.usuarios.criar(CONTA_DA_ANA);
      await repos.usuarios.criar(CONTA_DO_INSTRUTOR);
      const t0 = new Date('2026-11-16T12:00:00.000Z');
      const t1 = new Date('2026-11-17T12:00:00.000Z');
      const t2 = new Date('2026-11-18T12:00:00.000Z');
      const base = {
        pedidoHash: 'h',
        aula: aula('a1', H10),
        pacote: { alunoId: 'ana', saldo: 1 },
      };
      await repos.idempotencia.salvar({ ...base, usuarioId: 'u-ana', chave: 'exp', expiraEm: t1 }, t0);
      await repos.idempotencia.salvar({ ...base, usuarioId: 'u-ana', chave: 'viva', expiraEm: t2 }, t0);
      await repos.idempotencia.salvar({ ...base, usuarioId: 'u-instrutor', chave: 'inst', expiraEm: t2 }, t0);

      expect(await repos.idempotencia.removerExpiradas(t1)).toBe(1);
      expect(await repos.idempotencia.buscar('u-ana', 'viva', t1)).toBeDefined();

      await repos.idempotencia.removerDoUsuario('u-ana');
      expect(await repos.idempotencia.buscar('u-ana', 'viva', t1)).toBeUndefined();
      expect(await repos.idempotencia.buscar('u-instrutor', 'inst', t1)).toBeDefined();

      const falha = new Error('falha');
      await expect(
        repos.emTransacao(async (tx) => {
          await tx.idempotencia.salvar({ ...base, usuarioId: 'u-ana', chave: 'rb', expiraEm: t2 }, t0);
          throw falha;
        }),
      ).rejects.toBe(falha);
      expect(await repos.idempotencia.buscar('u-ana', 'rb', t0)).toBeUndefined();
    });

    it('pacote: debitar consome 1 crédito e devolve o saldo novo', async () => {
      await repos.pacotes.creditar('ana', 2);

      expect(await repos.pacotes.debitar('ana')).toEqual({ alunoId: 'ana', saldo: 1 });
      expect(await repos.pacotes.buscarPorAluno('ana')).toEqual({ alunoId: 'ana', saldo: 1 });
    });

    it('R5: debitar sem pacote ou com saldo zero lança SaldoInsuficiente e não fica negativo', async () => {
      await expect(repos.pacotes.debitar('ana')).rejects.toBeInstanceOf(SaldoInsuficiente);

      await repos.pacotes.creditar('ana', 1);
      await repos.pacotes.debitar('ana');

      await expect(repos.pacotes.debitar('ana')).rejects.toBeInstanceOf(SaldoInsuficiente);
      expect(await repos.pacotes.buscarPorAluno('ana')).toEqual({ alunoId: 'ana', saldo: 0 });
    });

    it('R5: de dois débitos simultâneos do último crédito, só um passa', async () => {
      await repos.pacotes.creditar('ana', 1);

      const resultados = await Promise.allSettled([
        repos.pacotes.debitar('ana'),
        repos.pacotes.debitar('ana'),
      ]);

      const recusados = resultados.filter((r) => r.status === 'rejected');
      expect(recusados).toHaveLength(1);
      expect(recusados[0]?.reason).toBeInstanceOf(SaldoInsuficiente);
      expect(await repos.pacotes.buscarPorAluno('ana')).toEqual({ alunoId: 'ana', saldo: 0 });
    });

    it('pacote: créditos simultâneos somam todos', async () => {
      await Promise.all([repos.pacotes.creditar('ana', 4), repos.pacotes.creditar('ana', 6)]);

      expect(await repos.pacotes.buscarPorAluno('ana')).toEqual({ alunoId: 'ana', saldo: 10 });
    });

    it('disponibilidade: publicar é idempotente e a consulta é [de, ate)', async () => {
      await repos.disponibilidade.publicar([H10, H11]);
      await repos.disponibilidade.publicar([H11, H12]);

      expect(await repos.disponibilidade.listarEntre(H10, H12)).toEqual([H10, H11]);
      expect(await repos.disponibilidade.listarEntre(H11, new Date(H12.getTime() + 1))).toEqual([
        H11,
        H12,
      ]);
    });

    it('disponibilidade: retirar apaga o horário uma vez; a segunda devolve false', async () => {
      await repos.disponibilidade.publicar([H10, H11]);

      expect(await repos.disponibilidade.retirar(H10)).toBe(true);
      expect(await repos.disponibilidade.retirar(H10)).toBe(false);
      expect(await repos.disponibilidade.retirar(H12)).toBe(false);
      expect(await repos.disponibilidade.listarEntre(H10, H12)).toEqual([H11]);
    });

    it('disponibilidade: travar diz se o horário está publicado', async () => {
      await repos.disponibilidade.publicar([H10]);

      expect(await repos.emTransacao((tx) => tx.disponibilidade.travar(H10))).toBe(true);
      expect(await repos.emTransacao((tx) => tx.disponibilidade.travar(H11))).toBe(false);
    });

    it('transação: retirar um horário é desfeito se o trabalho lança depois', async () => {
      await repos.disponibilidade.publicar([H10]);
      const falha = new Error('falha no meio');

      await expect(
        repos.emTransacao(async (tx) => {
          await tx.disponibilidade.retirar(H10);
          throw falha;
        }),
      ).rejects.toBe(falha);

      expect(await repos.disponibilidade.listarEntre(H10, H11)).toEqual([H10]);
    });

    it('R4: reserva e retirada simultâneas nunca deixam aula reservada em horário retirado', async () => {
      await repos.disponibilidade.publicar([H10]);
      const recusa = new Error('há aula reservada');

      // Os dois lados como os casos de uso fazem: a reserva trava o horário antes de gravar
      // a aula; a retirada apaga o horário e só depois procura aula reservada nele.
      await Promise.allSettled([
        repos.emTransacao(async (tx) => {
          if (await tx.disponibilidade.travar(H10)) await tx.aulas.salvar(aula('a1', H10));
        }),
        repos.emTransacao(async (tx) => {
          if (!(await tx.disponibilidade.retirar(H10))) return;
          const aulas = await tx.aulas.listarEntre(H10, H11);
          if (aulas.some((a) => a.status === 'reservada')) throw recusa;
        }),
      ]);

      const publicado = (await repos.disponibilidade.listarEntre(H10, H11)).length === 1;
      const reservada = (await repos.aulas.buscarPorId('a1')) !== undefined;
      // Ou a reserva entrou e o horário ficou, ou o horário saiu e não há aula.
      expect(publicado).toBe(reservada);
    });

    it('aula: guarda, busca por id e atualiza o status', async () => {
      await repos.aulas.salvar(aula('a1', H10));
      expect(await repos.aulas.buscarPorId('a1')).toEqual(aula('a1', H10));
      expect(await repos.aulas.buscarPorId('fantasma')).toBeUndefined();

      await repos.aulas.salvar(aula('a1', H10, 'cancelada'));

      expect(await repos.aulas.buscarPorId('a1')).toEqual(aula('a1', H10, 'cancelada'));
    });

    it('aula: lista reservadas e canceladas em [de, ate) em ordem de início', async () => {
      await repos.aulas.salvar(aula('a2', H11, 'cancelada'));
      await repos.aulas.salvar(aula('a1', H10));
      await repos.aulas.salvar(aula('a3', H12));

      const lista = await repos.aulas.listarEntre(H10, H12);

      expect(lista.map((a) => a.id)).toEqual(['a1', 'a2']);
    });

    it('R3: recusa uma segunda aula reservada no mesmo horário', async () => {
      await repos.aulas.salvar(aula('a1', H10));

      await expect(repos.aulas.salvar(aula('a2', H10))).rejects.toBeInstanceOf(HorarioOcupado);
      expect(await repos.aulas.buscarPorId('a2')).toBeUndefined();
    });

    it('R3: salvar a mesma aula de novo não conflita com ela mesma', async () => {
      await repos.aulas.salvar(aula('a1', H10));

      await expect(repos.aulas.salvar(aula('a1', H10))).resolves.toBeUndefined();
    });

    it('R3: cancelar libera o horário para outra reserva', async () => {
      await repos.aulas.salvar(aula('a1', H10));
      await repos.aulas.salvar(aula('a1', H10, 'cancelada'));

      await expect(repos.aulas.salvar(aula('a2', H10))).resolves.toBeUndefined();
    });

    it('aula: cancelar muda o status uma vez; a segunda tentativa devolve false', async () => {
      await repos.aulas.salvar(aula('a1', H10));

      expect(await repos.aulas.cancelar('a1')).toBe(true);
      expect(await repos.aulas.buscarPorId('a1')).toEqual(aula('a1', H10, 'cancelada'));
      expect(await repos.aulas.cancelar('a1')).toBe(false);
      expect(await repos.aulas.cancelar('fantasma')).toBe(false);
    });

    it('R6: de dois cancelamentos simultâneos da mesma aula, só um muda o status', async () => {
      await repos.aulas.salvar(aula('a1', H10));

      const mudou = await Promise.all([repos.aulas.cancelar('a1'), repos.aulas.cancelar('a1')]);

      expect(mudou.filter(Boolean)).toHaveLength(1);
    });

    it('transação: confirma tudo o que foi gravado e devolve o resultado', async () => {
      await repos.pacotes.creditar('ana', 1);

      const saldo = await repos.emTransacao(async (tx) => {
        await tx.aulas.salvar(aula('a1', H10));
        return (await tx.pacotes.debitar('ana')).saldo;
      });

      expect(saldo).toBe(0);
      expect(await repos.aulas.buscarPorId('a1')).toEqual(aula('a1', H10));
      expect(await repos.pacotes.buscarPorAluno('ana')).toEqual({ alunoId: 'ana', saldo: 0 });
    });

    it('transação: se uma gravação falha, a anterior é desfeita', async () => {
      // Aluno sem saldo: a aula é gravada e o débito falha em seguida.
      await expect(
        repos.emTransacao(async (tx) => {
          await tx.aulas.salvar(aula('a1', H10));
          await tx.pacotes.debitar('ana');
        }),
      ).rejects.toBeInstanceOf(SaldoInsuficiente);

      expect(await repos.aulas.buscarPorId('a1')).toBeUndefined();
    });

    it('transação: desfaz também o crédito quando o trabalho lança depois dele', async () => {
      await repos.pacotes.creditar('ana', 3);
      const falha = new Error('falha no meio');

      await expect(
        repos.emTransacao(async (tx) => {
          await tx.pacotes.creditar('ana', 1);
          throw falha;
        }),
      ).rejects.toBe(falha);

      expect(await repos.pacotes.buscarPorAluno('ana')).toEqual({ alunoId: 'ana', saldo: 3 });
    });
  });
}
