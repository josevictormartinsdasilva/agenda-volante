import {
  ConflitoDeIdempotencia,
  EmailJaCadastrado,
  HorarioOcupado,
  SaldoInsuficiente,
} from '../../domain/erros.js';
import type {
  AlunoRepository,
  Armazenamento,
  AulaRepository,
  CodigoDeRedefinicaoRepository,
  DisponibilidadeRepository,
  IdempotenciaRepository,
  MovimentacaoRepository,
  PacoteRepository,
  Repositorios,
  SessaoRepository,
  UsuarioRepository,
} from '../../domain/repositorios.js';
import type {
  Aluno,
  Aula,
  CodigoDeRedefinicao,
  MovimentacaoDeCredito,
  Pacote,
  Papel,
  RegistroDeIdempotencia,
  Sessao,
  Usuario,
} from '../../domain/tipos.js';

/**
 * Tabela em memória: um Map com "retrato", que copia o estado e devolve a função que o
 * restaura (o "rollback" da transação). Os valores são imutáveis, então copiar o Map basta.
 */
class Tabela<V> {
  linhas = new Map<string, V>();

  retrato(): () => void {
    const copia = new Map(this.linhas);
    return () => {
      this.linhas = copia;
    };
  }
}

/**
 * Implementações em memória das portas de persistência: os dados somem ao reiniciar.
 * Cumprem o mesmo contrato da versão Prisma (`tests/infra/contrato-de-repositorios.ts`).
 *
 * Os métodos checam e gravam sem `await` no meio, então cada um é atômico: o Node não
 * troca de requisição dentro de um trecho síncrono.
 */
class AlunoEmMemoria implements AlunoRepository {
  readonly tabela = new Tabela<Aluno>();

  async salvar(aluno: Aluno): Promise<void> {
    this.tabela.linhas.set(aluno.id, aluno);
  }

  async buscarPorId(id: string): Promise<Aluno | undefined> {
    return this.tabela.linhas.get(id);
  }

  async listar(): Promise<Aluno[]> {
    return [...this.tabela.linhas.values()].sort((a, b) => a.nome.localeCompare(b.nome));
  }
}

class UsuarioEmMemoria implements UsuarioRepository {
  /** Chave: e-mail (único, como o índice do Postgres). */
  readonly tabela = new Tabela<Usuario>();

  async criar(usuario: Usuario): Promise<void> {
    if (this.tabela.linhas.has(usuario.email)) throw new EmailJaCadastrado();
    this.tabela.linhas.set(usuario.email, usuario);
  }

  async buscarPorEmail(email: string): Promise<Usuario | undefined> {
    return this.tabela.linhas.get(email);
  }

  async buscarPorId(id: string): Promise<Usuario | undefined> {
    return [...this.tabela.linhas.values()].find((u) => u.id === id);
  }

  async buscarPorAluno(alunoId: string): Promise<Usuario | undefined> {
    return [...this.tabela.linhas.values()].find((u) => u.alunoId === alunoId);
  }

  async listarPorPapel(papel: Papel): Promise<Usuario[]> {
    return [...this.tabela.linhas.values()]
      .filter((u) => u.papel === papel)
      .sort((a, b) => a.email.localeCompare(b.email));
  }

  async trocarSenha(id: string, senhaHash: string): Promise<void> {
    const usuario = await this.buscarPorId(id);
    if (usuario) this.tabela.linhas.set(usuario.email, { ...usuario, senhaHash });
  }

  async trocarEmail(id: string, email: string): Promise<void> {
    const usuario = await this.buscarPorId(id);
    if (!usuario || usuario.email === email) return;
    if (this.tabela.linhas.has(email)) throw new EmailJaCadastrado();
    this.tabela.linhas.delete(usuario.email);
    this.tabela.linhas.set(email, { ...usuario, email });
  }

  async remover(id: string): Promise<void> {
    const usuario = await this.buscarPorId(id);
    if (usuario) this.tabela.linhas.delete(usuario.email);
  }
}

class CodigoEmMemoria implements CodigoDeRedefinicaoRepository {
  /** Chave: id da conta (um código por conta). */
  readonly tabela = new Tabela<CodigoDeRedefinicao>();

  async salvar(codigo: CodigoDeRedefinicao): Promise<void> {
    this.tabela.linhas.set(codigo.usuarioId, codigo);
  }

  async buscar(usuarioId: string): Promise<CodigoDeRedefinicao | undefined> {
    return this.tabela.linhas.get(usuarioId);
  }

  async consumir(usuarioId: string, codigoHash: string, agora: Date): Promise<boolean> {
    const codigo = this.tabela.linhas.get(usuarioId);
    if (!codigo || codigo.codigoHash !== codigoHash) return false;
    if (codigo.expiraEm.getTime() <= agora.getTime()) return false;
    this.tabela.linhas.delete(usuarioId);
    return true;
  }

  async remover(usuarioId: string): Promise<void> {
    this.tabela.linhas.delete(usuarioId);
  }

  async removerExpirados(ate: Date): Promise<number> {
    let removidos = 0;
    for (const [usuarioId, codigo] of this.tabela.linhas) {
      if (codigo.expiraEm.getTime() <= ate.getTime()) {
        this.tabela.linhas.delete(usuarioId);
        removidos++;
      }
    }
    return removidos;
  }
}

class SessaoEmMemoria implements SessaoRepository {
  readonly tabela = new Tabela<Sessao>();

  async salvar(sessao: Sessao): Promise<void> {
    this.tabela.linhas.set(sessao.tokenHash, sessao);
  }

  async buscar(tokenHash: string): Promise<Sessao | undefined> {
    return this.tabela.linhas.get(tokenHash);
  }

  async remover(tokenHash: string): Promise<void> {
    this.tabela.linhas.delete(tokenHash);
  }

  async removerDoUsuario(usuarioId: string, excetoTokenHash?: string): Promise<number> {
    let removidas = 0;
    for (const [tokenHash, sessao] of this.tabela.linhas) {
      if (sessao.usuarioId === usuarioId && tokenHash !== excetoTokenHash) {
        this.tabela.linhas.delete(tokenHash);
        removidas++;
      }
    }
    return removidas;
  }

  async removerExpiradas(ate: Date): Promise<number> {
    let removidas = 0;
    for (const [tokenHash, sessao] of this.tabela.linhas) {
      if (sessao.expiraEm.getTime() <= ate.getTime()) {
        this.tabela.linhas.delete(tokenHash);
        removidas++;
      }
    }
    return removidas;
  }
}

class PacoteEmMemoria implements PacoteRepository {
  readonly tabela = new Tabela<Pacote>();

  async creditar(alunoId: string, quantidade: number): Promise<Pacote> {
    const pacote = { alunoId, saldo: (this.tabela.linhas.get(alunoId)?.saldo ?? 0) + quantidade };
    this.tabela.linhas.set(alunoId, pacote);
    return pacote;
  }

  async debitar(alunoId: string): Promise<Pacote> {
    const atual = this.tabela.linhas.get(alunoId);
    if (!atual || atual.saldo < 1) throw new SaldoInsuficiente();
    const pacote = { alunoId, saldo: atual.saldo - 1 };
    this.tabela.linhas.set(alunoId, pacote);
    return pacote;
  }

  async buscarPorAluno(alunoId: string): Promise<Pacote | undefined> {
    return this.tabela.linhas.get(alunoId);
  }

  async listar(): Promise<Pacote[]> {
    return [...this.tabela.linhas.values()];
  }

  async remover(alunoId: string): Promise<void> {
    this.tabela.linhas.delete(alunoId);
  }
}

class MovimentacaoEmMemoria implements MovimentacaoRepository {
  readonly tabela = new Tabela<{ mov: MovimentacaoDeCredito; seq: number }>();
  private sequencia = 0;

  async registrar(movimentacao: MovimentacaoDeCredito): Promise<void> {
    this.tabela.linhas.set(movimentacao.id, { mov: movimentacao, seq: ++this.sequencia });
  }

  async listarDoAluno(alunoId: string): Promise<MovimentacaoDeCredito[]> {
    return [...this.tabela.linhas.values()]
      .filter((item) => item.mov.alunoId === alunoId)
      .sort(
        (a, b) =>
          b.mov.ocorridaEm.getTime() - a.mov.ocorridaEm.getTime() || b.seq - a.seq,
      )
      .map((item) => item.mov);
  }
}

class IdempotenciaEmMemoria implements IdempotenciaRepository {
  /** Chave composta `usuarioId\0chave`: cada conta tem o próprio espaço de chaves. */
  readonly tabela = new Tabela<RegistroDeIdempotencia>();

  private chaveDe(usuarioId: string, chave: string) {
    return `${usuarioId}\0${chave}`;
  }

  async buscar(
    usuarioId: string,
    chave: string,
    agora: Date,
  ): Promise<RegistroDeIdempotencia | undefined> {
    const registro = this.tabela.linhas.get(this.chaveDe(usuarioId, chave));
    if (!registro || registro.expiraEm.getTime() <= agora.getTime()) return undefined;
    return registro;
  }

  async salvar(registro: RegistroDeIdempotencia, agora: Date): Promise<void> {
    const chaveComposta = this.chaveDe(registro.usuarioId, registro.chave);
    const existente = this.tabela.linhas.get(chaveComposta);
    if (existente && existente.expiraEm.getTime() > agora.getTime()) {
      throw new ConflitoDeIdempotencia();
    }
    this.tabela.linhas.set(chaveComposta, registro);
  }

  async removerDoUsuario(usuarioId: string): Promise<void> {
    for (const [k, registro] of this.tabela.linhas) {
      if (registro.usuarioId === usuarioId) this.tabela.linhas.delete(k);
    }
  }

  async removerExpiradas(ate: Date): Promise<number> {
    let removidas = 0;
    for (const [k, registro] of this.tabela.linhas) {
      if (registro.expiraEm.getTime() <= ate.getTime()) {
        this.tabela.linhas.delete(k);
        removidas++;
      }
    }
    return removidas;
  }
}

class DisponibilidadeEmMemoria implements DisponibilidadeRepository {
  /** Chave: o instante em ms (o Map descarta duplicados). */
  readonly tabela = new Tabela<Date>();

  async publicar(inicios: readonly Date[]): Promise<void> {
    for (const inicio of inicios) this.tabela.linhas.set(String(inicio.getTime()), inicio);
  }

  async listarEntre(de: Date, ate: Date): Promise<Date[]> {
    return [...this.tabela.linhas.values()]
      .filter((d) => d.getTime() >= de.getTime() && d.getTime() < ate.getTime())
      .sort((a, b) => a.getTime() - b.getTime());
  }

  async retirar(inicio: Date): Promise<boolean> {
    return this.tabela.linhas.delete(String(inicio.getTime()));
  }

  async travar(inicio: Date): Promise<boolean> {
    // Não há o que travar: as transações em memória já rodam uma por vez.
    return this.tabela.linhas.has(String(inicio.getTime()));
  }
}

class AulaEmMemoria implements AulaRepository {
  readonly tabela = new Tabela<Aula>();

  async salvar(aula: Aula): Promise<void> {
    // R3 no armazenamento, como o índice único parcial do Postgres.
    const conflito = [...this.tabela.linhas.values()].some(
      (a) =>
        a.id !== aula.id &&
        a.status === 'reservada' &&
        aula.status === 'reservada' &&
        a.inicio.getTime() === aula.inicio.getTime(),
    );
    if (conflito) throw new HorarioOcupado();
    this.tabela.linhas.set(aula.id, aula);
  }

  async cancelar(id: string): Promise<boolean> {
    const aula = this.tabela.linhas.get(id);
    if (aula?.status !== 'reservada') return false;
    this.tabela.linhas.set(id, { ...aula, status: 'cancelada' });
    return true;
  }

  async buscarPorId(id: string): Promise<Aula | undefined> {
    return this.tabela.linhas.get(id);
  }

  async listarEntre(de: Date, ate: Date): Promise<Aula[]> {
    return [...this.tabela.linhas.values()]
      .filter((a) => a.inicio.getTime() >= de.getTime() && a.inicio.getTime() < ate.getTime())
      .sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
  }

  async listarDoAluno(alunoId: string): Promise<Aula[]> {
    return [...this.tabela.linhas.values()]
      .filter((a) => a.alunoId === alunoId)
      .sort((a, b) => a.inicio.getTime() - b.inicio.getTime());
  }
}

export function criarRepositoriosEmMemoria(): Armazenamento {
  const alunos = new AlunoEmMemoria();
  const usuarios = new UsuarioEmMemoria();
  const sessoes = new SessaoEmMemoria();
  const codigos = new CodigoEmMemoria();
  const pacotes = new PacoteEmMemoria();
  const movimentacoes = new MovimentacaoEmMemoria();
  const idempotencia = new IdempotenciaEmMemoria();
  const disponibilidade = new DisponibilidadeEmMemoria();
  const aulas = new AulaEmMemoria();
  const repos: Repositorios = {
    alunos,
    usuarios,
    sessoes,
    codigos,
    pacotes,
    movimentacoes,
    idempotencia,
    disponibilidade,
    aulas,
  };
  // O que uma transação que falha desfaz.
  const tabelas = [
    alunos,
    usuarios,
    sessoes,
    codigos,
    pacotes,
    movimentacoes,
    idempotencia,
    disponibilidade,
    aulas,
  ].map((r) => r.tabela);

  // Uma transação por vez: cada uma espera a anterior terminar. Assim o retrato tirado no
  // início não apaga, ao ser restaurado, o que outra transação gravou no meio.
  // Limite: uma gravação feita fora de transação enquanto outra está aberta se perde se
  // ela falhar.
  let fila: Promise<unknown> = Promise.resolve();

  return {
    ...repos,
    emTransacao<T>(trabalho: (repos: Repositorios) => Promise<T>): Promise<T> {
      const execucao = fila.then(async () => {
        const desfazer = tabelas.map((tabela) => tabela.retrato());
        try {
          return await trabalho(repos);
        } catch (erro) {
          for (const restaurar of desfazer) restaurar();
          throw erro;
        }
      });
      fila = execucao.catch(() => undefined);
      return execucao;
    },
  };
}
