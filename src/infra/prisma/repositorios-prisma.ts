import { Prisma, type PrismaClient } from './generated/client.js';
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

/** Violação de índice único: o parcial de R3 em Aula.inicio ou o do e-mail em Usuario. */
const VIOLACAO_DE_UNICIDADE = 'P2002';

function ehViolacaoDeUnicidade(erro: unknown): boolean {
  return (
    erro instanceof Prisma.PrismaClientKnownRequestError && erro.code === VIOLACAO_DE_UNICIDADE
  );
}

/**
 * O que os repositórios usam do Prisma: o client normal ou o de dentro de uma transação.
 * Os dois têm os mesmos modelos; o `PrismaClient` só acrescenta `$transaction` e afins.
 */
type Db = Prisma.TransactionClient;

class AlunoPrisma implements AlunoRepository {
  constructor(private readonly db: Db) {}

  async salvar(aluno: Aluno): Promise<void> {
    await this.db.aluno.upsert({
      where: { id: aluno.id },
      create: { id: aluno.id, nome: aluno.nome },
      update: { nome: aluno.nome },
    });
  }

  async buscarPorId(id: string): Promise<Aluno | undefined> {
    const aluno = await this.db.aluno.findUnique({ where: { id } });
    return aluno ?? undefined;
  }

  async listar(): Promise<Aluno[]> {
    return this.db.aluno.findMany({ orderBy: { nome: 'asc' } });
  }
}

class UsuarioPrisma implements UsuarioRepository {
  constructor(private readonly db: Db) {}

  async criar(usuario: Usuario): Promise<void> {
    try {
      await this.db.usuario.create({ data: usuario });
    } catch (erro) {
      // O índice único do e-mail decide: de dois cadastros simultâneos, um cai aqui.
      if (ehViolacaoDeUnicidade(erro)) throw new EmailJaCadastrado();
      throw erro;
    }
  }

  async buscarPorEmail(email: string): Promise<Usuario | undefined> {
    const usuario = await this.db.usuario.findUnique({ where: { email } });
    return usuario ?? undefined;
  }

  async buscarPorId(id: string): Promise<Usuario | undefined> {
    const usuario = await this.db.usuario.findUnique({ where: { id } });
    return usuario ?? undefined;
  }

  async buscarPorAluno(alunoId: string): Promise<Usuario | undefined> {
    const usuario = await this.db.usuario.findUnique({ where: { alunoId } });
    return usuario ?? undefined;
  }

  async listarPorPapel(papel: Papel): Promise<Usuario[]> {
    return this.db.usuario.findMany({ where: { papel }, orderBy: { email: 'asc' } });
  }

  async trocarSenha(id: string, senhaHash: string): Promise<void> {
    await this.db.usuario.update({ where: { id }, data: { senhaHash } });
  }

  async trocarEmail(id: string, email: string): Promise<void> {
    try {
      await this.db.usuario.update({ where: { id }, data: { email } });
    } catch (erro) {
      if (ehViolacaoDeUnicidade(erro)) throw new EmailJaCadastrado();
      throw erro;
    }
  }

  async remover(id: string): Promise<void> {
    // Sessões e código de redefinição saem junto (onDelete: Cascade no schema).
    await this.db.usuario.delete({ where: { id } });
  }
}

class CodigoPrisma implements CodigoDeRedefinicaoRepository {
  constructor(private readonly db: Db) {}

  async salvar(codigo: CodigoDeRedefinicao): Promise<void> {
    const { usuarioId, ...dados } = codigo;
    await this.db.codigoDeRedefinicao.upsert({ where: { usuarioId }, create: codigo, update: dados });
  }

  async buscar(usuarioId: string): Promise<CodigoDeRedefinicao | undefined> {
    const codigo = await this.db.codigoDeRedefinicao.findUnique({ where: { usuarioId } });
    return codigo ?? undefined;
  }

  async consumir(usuarioId: string, codigoHash: string, agora: Date): Promise<boolean> {
    const { count } = await this.db.codigoDeRedefinicao.deleteMany({
      where: { usuarioId, codigoHash, expiraEm: { gt: agora } },
    });
    return count === 1;
  }

  async remover(usuarioId: string): Promise<void> {
    await this.db.codigoDeRedefinicao.deleteMany({ where: { usuarioId } });
  }

  async removerExpirados(ate: Date): Promise<number> {
    const { count } = await this.db.codigoDeRedefinicao.deleteMany({
      where: { expiraEm: { lte: ate } },
    });
    return count;
  }
}

class SessaoPrisma implements SessaoRepository {
  constructor(private readonly db: Db) {}

  async salvar(sessao: Sessao): Promise<void> {
    await this.db.sessao.create({ data: sessao });
  }

  async buscar(tokenHash: string): Promise<Sessao | undefined> {
    const sessao = await this.db.sessao.findUnique({ where: { tokenHash } });
    return sessao ?? undefined;
  }

  async remover(tokenHash: string): Promise<void> {
    // `deleteMany` não lança quando a sessão já não existe (logout repetido).
    await this.db.sessao.deleteMany({ where: { tokenHash } });
  }

  async removerDoUsuario(usuarioId: string, excetoTokenHash?: string): Promise<number> {
    const { count } = await this.db.sessao.deleteMany({
      where:
        excetoTokenHash === undefined
          ? { usuarioId }
          : { usuarioId, tokenHash: { not: excetoTokenHash } },
    });
    return count;
  }

  async removerExpiradas(ate: Date): Promise<number> {
    // Usa o índice em `expiraEm`: um DELETE só, sem trazer as linhas para a aplicação.
    const { count } = await this.db.sessao.deleteMany({ where: { expiraEm: { lte: ate } } });
    return count;
  }
}

class PacotePrisma implements PacoteRepository {
  constructor(private readonly db: Db) {}

  async creditar(alunoId: string, quantidade: number): Promise<Pacote> {
    // `increment` vira `saldo = saldo + n` no SQL: a soma é feita pelo banco, não aqui.
    return this.db.pacote.upsert({
      where: { alunoId },
      create: { alunoId, saldo: quantidade },
      update: { saldo: { increment: quantidade } },
    });
  }

  async debitar(alunoId: string): Promise<Pacote> {
    // Um único `UPDATE ... WHERE saldo >= 1 RETURNING`: checar e debitar são atômicos.
    // De dois débitos simultâneos do último crédito, o segundo espera o primeiro,
    // reavalia o WHERE e não encontra linha.
    const [pacote] = await this.db.pacote.updateManyAndReturn({
      where: { alunoId, saldo: { gte: 1 } },
      data: { saldo: { decrement: 1 } },
    });
    if (!pacote) throw new SaldoInsuficiente();
    return pacote;
  }

  async buscarPorAluno(alunoId: string): Promise<Pacote | undefined> {
    const pacote = await this.db.pacote.findUnique({ where: { alunoId } });
    return pacote ?? undefined;
  }

  async listar(): Promise<Pacote[]> {
    return this.db.pacote.findMany();
  }

  async remover(alunoId: string): Promise<void> {
    await this.db.pacote.deleteMany({ where: { alunoId } });
  }
}

class MovimentacaoPrisma implements MovimentacaoRepository {
  constructor(private readonly db: Db) {}

  async registrar(movimentacao: MovimentacaoDeCredito): Promise<void> {
    await this.db.movimentacaoDeCredito.create({ data: movimentacao });
  }

  async listarDoAluno(alunoId: string): Promise<MovimentacaoDeCredito[]> {
    const linhas = await this.db.movimentacaoDeCredito.findMany({
      where: { alunoId },
      orderBy: [{ ocorridaEm: 'desc' }, { sequencia: 'desc' }],
    });
    return linhas.map(({ sequencia: _sequencia, ...movimentacao }) => movimentacao);
  }
}

class IdempotenciaPrisma implements IdempotenciaRepository {
  constructor(private readonly db: Db) {}

  async buscar(
    usuarioId: string,
    chave: string,
    agora: Date,
  ): Promise<RegistroDeIdempotencia | undefined> {
    const linha = await this.db.chaveDeIdempotencia.findUnique({
      where: { usuarioId_chave: { usuarioId, chave } },
    });
    if (!linha || linha.expiraEm.getTime() <= agora.getTime()) return undefined;
    return {
      usuarioId: linha.usuarioId,
      chave: linha.chave,
      pedidoHash: linha.pedidoHash,
      aula: {
        id: linha.aulaId,
        alunoId: linha.alunoId,
        inicio: linha.aulaInicio,
        fim: linha.aulaFim,
        status: 'reservada',
      },
      pacote: { alunoId: linha.alunoId, saldo: linha.saldoApos },
      expiraEm: linha.expiraEm,
    };
  }

  async salvar(registro: RegistroDeIdempotencia, agora: Date): Promise<void> {
    await this.db.chaveDeIdempotencia.deleteMany({
      where: { usuarioId: registro.usuarioId, chave: registro.chave, expiraEm: { lte: agora } },
    });
    try {
      await this.db.chaveDeIdempotencia.create({
        data: {
          usuarioId: registro.usuarioId,
          chave: registro.chave,
          pedidoHash: registro.pedidoHash,
          aulaId: registro.aula.id,
          alunoId: registro.aula.alunoId,
          aulaInicio: registro.aula.inicio,
          aulaFim: registro.aula.fim,
          saldoApos: registro.pacote.saldo,
          expiraEm: registro.expiraEm,
        },
      });
    } catch (erro) {
      if (ehViolacaoDeUnicidade(erro)) throw new ConflitoDeIdempotencia();
      throw erro;
    }
  }

  async removerDoUsuario(usuarioId: string): Promise<void> {
    await this.db.chaveDeIdempotencia.deleteMany({ where: { usuarioId } });
  }

  async removerExpiradas(ate: Date): Promise<number> {
    const { count } = await this.db.chaveDeIdempotencia.deleteMany({
      where: { expiraEm: { lte: ate } },
    });
    return count;
  }
}

class DisponibilidadePrisma implements DisponibilidadeRepository {
  constructor(private readonly db: Db) {}

  async publicar(inicios: readonly Date[]): Promise<void> {
    await this.db.disponibilidade.createMany({
      data: inicios.map((inicio) => ({ inicio })),
      skipDuplicates: true,
    });
  }

  async listarEntre(de: Date, ate: Date): Promise<Date[]> {
    const linhas = await this.db.disponibilidade.findMany({
      where: { inicio: { gte: de, lt: ate } },
      orderBy: { inicio: 'asc' },
    });
    return linhas.map((linha) => linha.inicio);
  }

  async retirar(inicio: Date): Promise<boolean> {
    // O DELETE trava a linha: se uma reserva a travou antes (`travar`), ele espera ela
    // terminar; e quem travar depois espera ele (ADR 0007).
    const { count } = await this.db.disponibilidade.deleteMany({ where: { inicio } });
    return count === 1;
  }

  async travar(inicio: Date): Promise<boolean> {
    // O Prisma não expressa `FOR SHARE`. Várias reservas podem travar o mesmo horário ao
    // mesmo tempo (o índice único de R3 decide entre elas); só o DELETE fica esperando.
    // Se a linha foi apagada enquanto esperava, o Postgres não a devolve.
    const linhas = await this.db.$queryRaw<unknown[]>`
      SELECT 1 FROM "Disponibilidade"
      WHERE "inicio" = ${inicio.toISOString()}::timestamptz
      FOR SHARE`;
    return linhas.length === 1;
  }
}

class AulaPrisma implements AulaRepository {
  constructor(private readonly db: Db) {}

  async salvar(aula: Aula): Promise<void> {
    const { id, ...dados } = aula;
    try {
      await this.db.aula.upsert({ where: { id }, create: aula, update: dados });
    } catch (erro) {
      if (ehViolacaoDeUnicidade(erro)) throw new HorarioOcupado();
      throw erro;
    }
  }

  async cancelar(id: string): Promise<boolean> {
    // O `status: 'reservada'` no WHERE é o que impede o cancelamento em dobro.
    const { count } = await this.db.aula.updateMany({
      where: { id, status: 'reservada' },
      data: { status: 'cancelada' },
    });
    return count === 1;
  }

  async buscarPorId(id: string): Promise<Aula | undefined> {
    const aula = await this.db.aula.findUnique({ where: { id } });
    return aula ?? undefined;
  }

  async listarEntre(de: Date, ate: Date): Promise<Aula[]> {
    return this.db.aula.findMany({
      where: { inicio: { gte: de, lt: ate } },
      orderBy: { inicio: 'asc' },
    });
  }

  async listarDoAluno(alunoId: string): Promise<Aula[]> {
    return this.db.aula.findMany({ where: { alunoId }, orderBy: { inicio: 'asc' } });
  }
}

function montar(db: Db): Repositorios {
  return {
    alunos: new AlunoPrisma(db),
    usuarios: new UsuarioPrisma(db),
    sessoes: new SessaoPrisma(db),
    codigos: new CodigoPrisma(db),
    pacotes: new PacotePrisma(db),
    movimentacoes: new MovimentacaoPrisma(db),
    idempotencia: new IdempotenciaPrisma(db),
    disponibilidade: new DisponibilidadePrisma(db),
    aulas: new AulaPrisma(db),
  };
}

export function criarRepositoriosPrisma(db: PrismaClient): Armazenamento {
  return {
    ...montar(db),
    // Transação interativa do Prisma: `trabalho` recebe repositórios ligados a ela;
    // se ele lançar, o Prisma faz ROLLBACK e nada do que gravou permanece.
    emTransacao: (trabalho) => db.$transaction((tx) => trabalho(montar(tx))),
  };
}
