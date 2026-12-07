import { Prisma, type PrismaClient } from '../../src/infra/prisma/generated/client.js';
import { describe, expect, it, vi } from 'vitest';
import {
  ConflitoDeIdempotencia,
  EmailJaCadastrado,
  HorarioOcupado,
  SaldoInsuficiente,
} from '../../src/domain/erros.js';
import { criarRepositoriosPrisma } from '../../src/infra/prisma/repositorios-prisma.js';

/**
 * Testa só o que o adaptador faz sozinho (traduzir resultados e erros) com um client
 * falso. O comportamento do SQL e do índice único é coberto pelo contrato em
 * repositorios-prisma.test.ts, que roda contra o Postgres do CI.
 */
const H10 = new Date('2026-11-20T13:00:00.000Z');
const H11 = new Date('2026-11-20T14:00:00.000Z');
const AULA = { id: 'a1', alunoId: 'ana', inicio: H10, fim: new Date('2026-11-20T13:50:00.000Z'), status: 'reservada' } as const;

function criarDbFalso() {
  const db = {
    aluno: { upsert: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    usuario: { create: vi.fn(), findUnique: vi.fn(), findMany: vi.fn(), update: vi.fn(), delete: vi.fn() },
    sessao: { create: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
    codigoDeRedefinicao: { upsert: vi.fn(), findUnique: vi.fn(), deleteMany: vi.fn() },
    pacote: {
      upsert: vi.fn(),
      updateManyAndReturn: vi.fn(),
      findUnique: vi.fn(),
      findMany: vi.fn(),
      deleteMany: vi.fn(),
    },
    movimentacaoDeCredito: { create: vi.fn(), findMany: vi.fn() },
    chaveDeIdempotencia: { findUnique: vi.fn(), create: vi.fn(), deleteMany: vi.fn() },
    disponibilidade: { createMany: vi.fn(), findMany: vi.fn(), deleteMany: vi.fn() },
    aula: { upsert: vi.fn(), updateMany: vi.fn(), findUnique: vi.fn(), findMany: vi.fn() },
    $queryRaw: vi.fn(),
    // Como o Prisma: chama o trabalho com o client da transação e repassa o resultado.
    $transaction: vi.fn(async (trabalho: (tx: unknown) => Promise<unknown>) => trabalho(db)),
  };
  return { db, repos: criarRepositoriosPrisma(db as unknown as PrismaClient) };
}

function erroPrisma(code: string) {
  return new Prisma.PrismaClientKnownRequestError('falha', { code, clientVersion: 'teste' });
}

describe('adaptador Prisma', () => {
  it('traduz a violação do índice único (P2002) em HorarioOcupado', async () => {
    const { db, repos } = criarDbFalso();
    db.aula.upsert.mockRejectedValue(erroPrisma('P2002'));

    await expect(repos.aulas.salvar(AULA)).rejects.toBeInstanceOf(HorarioOcupado);
  });

  it('conta: traduz a violação do índice único do e-mail em EmailJaCadastrado e repassa o resto', async () => {
    const { db, repos } = criarDbFalso();
    const conta = { id: 'u1', email: 'ana@exemplo.com', senhaHash: 'h', papel: 'aluno', alunoId: 'ana' } as const;
    const falha = erroPrisma('P2003');
    db.usuario.create.mockRejectedValueOnce(erroPrisma('P2002')).mockRejectedValueOnce(falha);

    await expect(repos.usuarios.criar(conta)).rejects.toBeInstanceOf(EmailJaCadastrado);
    await expect(repos.usuarios.criar(conta)).rejects.toBe(falha);
    expect(db.usuario.create).toHaveBeenCalledWith({ data: conta });
  });

  it('conta e sessão: devolvem undefined quando não há linha, e consultam com o filtro certo', async () => {
    const { db, repos } = criarDbFalso();
    db.usuario.findUnique.mockResolvedValue(null);
    db.usuario.findMany.mockResolvedValue([]);
    db.sessao.findUnique.mockResolvedValue(null);
    db.aluno.findMany.mockResolvedValue([{ id: 'ana', nome: 'Ana' }]);

    expect(await repos.usuarios.buscarPorEmail('x@exemplo.com')).toBeUndefined();
    expect(await repos.usuarios.listarPorPapel('aluno')).toEqual([]);
    expect(await repos.sessoes.buscar('resumo')).toBeUndefined();
    expect(await repos.alunos.listar()).toEqual([{ id: 'ana', nome: 'Ana' }]);

    expect(db.usuario.findUnique).toHaveBeenCalledWith({ where: { email: 'x@exemplo.com' } });
    expect(db.usuario.findMany).toHaveBeenCalledWith({ where: { papel: 'aluno' }, orderBy: { email: 'asc' } });
    expect(db.sessao.findUnique).toHaveBeenCalledWith({ where: { tokenHash: 'resumo' } });
    expect(db.aluno.findMany).toHaveBeenCalledWith({ orderBy: { nome: 'asc' } });
  });

  it('sessão: grava a linha e remove com deleteMany, que não lança se ela já não existe', async () => {
    const { db, repos } = criarDbFalso();
    const sessao = { tokenHash: 'resumo', usuarioId: 'u1', papel: 'aluno', alunoId: 'ana', expiraEm: H10 } as const;

    await repos.sessoes.salvar(sessao);
    await repos.sessoes.remover('resumo');

    expect(db.sessao.create).toHaveBeenCalledWith({ data: sessao });
    expect(db.sessao.deleteMany).toHaveBeenCalledWith({ where: { tokenHash: 'resumo' } });
  });

  it('sessão: remove as expiradas com um deleteMany por data e devolve a contagem', async () => {
    const { db, repos } = criarDbFalso();
    db.sessao.deleteMany.mockResolvedValue({ count: 3 });

    expect(await repos.sessoes.removerExpiradas(H10)).toBe(3);
    expect(db.sessao.deleteMany).toHaveBeenCalledWith({ where: { expiraEm: { lte: H10 } } });
  });

  it('conta: busca por id e por aluno (undefined sem linha), troca senha e e-mail e remove', async () => {
    const { db, repos } = criarDbFalso();
    const falha = erroPrisma('P2025');
    db.usuario.findUnique.mockResolvedValue(null);
    db.usuario.update
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(erroPrisma('P2002'))
      .mockRejectedValueOnce(falha);

    expect(await repos.usuarios.buscarPorId('u1')).toBeUndefined();
    expect(await repos.usuarios.buscarPorAluno('ana')).toBeUndefined();
    await repos.usuarios.trocarSenha('u1', 'hash-novo');
    await repos.usuarios.trocarEmail('u1', 'novo@exemplo.com');
    await expect(repos.usuarios.trocarEmail('u1', 'usado@exemplo.com')).rejects.toBeInstanceOf(
      EmailJaCadastrado,
    );
    await expect(repos.usuarios.trocarEmail('u1', 'erro@exemplo.com')).rejects.toBe(falha);
    await repos.usuarios.remover('u1');

    expect(db.usuario.findUnique).toHaveBeenCalledWith({ where: { id: 'u1' } });
    expect(db.usuario.findUnique).toHaveBeenCalledWith({ where: { alunoId: 'ana' } });
    expect(db.usuario.update).toHaveBeenCalledWith({ where: { id: 'u1' }, data: { senhaHash: 'hash-novo' } });
    expect(db.usuario.update).toHaveBeenCalledWith({
      where: { id: 'u1' },
      data: { email: 'novo@exemplo.com' },
    });
    expect(db.usuario.delete).toHaveBeenCalledWith({ where: { id: 'u1' } });
  });

  it('sessão: remove as do usuário, com ou sem uma sessão poupada', async () => {
    const { db, repos } = criarDbFalso();
    db.sessao.deleteMany.mockResolvedValue({ count: 2 });

    expect(await repos.sessoes.removerDoUsuario('u1', 'poupar')).toBe(2);
    await repos.sessoes.removerDoUsuario('u1');

    expect(db.sessao.deleteMany).toHaveBeenCalledWith({
      where: { usuarioId: 'u1', tokenHash: { not: 'poupar' } },
    });
    expect(db.sessao.deleteMany).toHaveBeenCalledWith({ where: { usuarioId: 'u1' } });
  });

  it('código: salva, busca, consome condicionalmente e remove expirados', async () => {
    const { db, repos } = criarDbFalso();
    const codigo = { usuarioId: 'u1', codigoHash: 'h', expiraEm: H11 };
    db.codigoDeRedefinicao.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(codigo);
    db.codigoDeRedefinicao.deleteMany
      .mockResolvedValueOnce({ count: 1 })
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 0 })
      .mockResolvedValueOnce({ count: 2 });

    await repos.codigos.salvar(codigo);
    expect(await repos.codigos.buscar('u1')).toBeUndefined();
    expect(await repos.codigos.buscar('u1')).toEqual(codigo);
    expect(await repos.codigos.consumir('u1', 'h', H10)).toBe(true);
    expect(await repos.codigos.consumir('u1', 'h', H10)).toBe(false);
    await repos.codigos.remover('u1');
    expect(await repos.codigos.removerExpirados(H11)).toBe(2);

    expect(db.codigoDeRedefinicao.upsert).toHaveBeenCalledWith({
      where: { usuarioId: 'u1' },
      create: codigo,
      update: { codigoHash: 'h', expiraEm: H11 },
    });
    expect(db.codigoDeRedefinicao.findUnique).toHaveBeenCalledWith({ where: { usuarioId: 'u1' } });
    expect(db.codigoDeRedefinicao.deleteMany).toHaveBeenCalledWith({
      where: { usuarioId: 'u1', codigoHash: 'h', expiraEm: { gt: H10 } },
    });
    expect(db.codigoDeRedefinicao.deleteMany).toHaveBeenCalledWith({ where: { usuarioId: 'u1' } });
    expect(db.codigoDeRedefinicao.deleteMany).toHaveBeenLastCalledWith({
      where: { expiraEm: { lte: H11 } },
    });
  });

  it('aulas do aluno: filtra pelo aluno e ordena pelo início', async () => {
    const { db, repos } = criarDbFalso();
    db.aula.findMany.mockResolvedValue([AULA]);

    expect(await repos.aulas.listarDoAluno('ana')).toEqual([AULA]);
    expect(db.aula.findMany).toHaveBeenCalledWith({ where: { alunoId: 'ana' }, orderBy: { inicio: 'asc' } });
  });

  it('pacotes: lista todos e remove por aluno com deleteMany', async () => {
    const { db, repos } = criarDbFalso();
    db.pacote.findMany.mockResolvedValue([{ alunoId: 'ana', saldo: 2 }]);

    expect(await repos.pacotes.listar()).toEqual([{ alunoId: 'ana', saldo: 2 }]);
    await repos.pacotes.remover('ana');
    expect(db.pacote.findMany).toHaveBeenCalledWith();
    expect(db.pacote.deleteMany).toHaveBeenCalledWith({ where: { alunoId: 'ana' } });
  });

  it('movimentações: registra e lista por aluno em ordem decrescente sem expor sequencia', async () => {
    const { db, repos } = criarDbFalso();
    const mov = {
      id: 'm1',
      alunoId: 'ana',
      tipo: 'compra' as const,
      delta: 5,
      saldoApos: 5,
      aulaId: null,
      ocorridaEm: H10,
    };
    db.movimentacaoDeCredito.findMany.mockResolvedValue([{ ...mov, sequencia: 7 }]);

    await repos.movimentacoes.registrar(mov);
    expect(await repos.movimentacoes.listarDoAluno('ana')).toEqual([mov]);

    expect(db.movimentacaoDeCredito.create).toHaveBeenCalledWith({ data: mov });
    expect(db.movimentacaoDeCredito.findMany).toHaveBeenCalledWith({
      where: { alunoId: 'ana' },
      orderBy: [{ ocorridaEm: 'desc' }, { sequencia: 'desc' }],
    });
  });

  it('idempotência: busca válida (ignora expirada/ausente), traduz P2002, remove por usuário e expiradas', async () => {
    const { db, repos } = criarDbFalso();
    const registro = {
      usuarioId: 'u1',
      chave: 'k1',
      pedidoHash: 'ana:h10',
      aula: AULA,
      pacote: { alunoId: 'ana', saldo: 2 },
      expiraEm: H11,
    };
    const linha = {
      usuarioId: 'u1',
      chave: 'k1',
      pedidoHash: 'ana:h10',
      aulaId: AULA.id,
      alunoId: AULA.alunoId,
      aulaInicio: AULA.inicio,
      aulaFim: AULA.fim,
      saldoApos: 2,
      expiraEm: H11,
    };
    db.chaveDeIdempotencia.findUnique
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(linha)
      .mockResolvedValueOnce(linha);

    expect(await repos.idempotencia.buscar('u1', 'k1', H10)).toBeUndefined();
    expect(await repos.idempotencia.buscar('u1', 'k1', H11)).toBeUndefined(); // vencida
    expect(await repos.idempotencia.buscar('u1', 'k1', H10)).toEqual(registro);

    const falha = erroPrisma('P2003');
    db.chaveDeIdempotencia.create
      .mockResolvedValueOnce(linha)
      .mockRejectedValueOnce(erroPrisma('P2002'))
      .mockRejectedValueOnce(falha);

    await repos.idempotencia.salvar(registro, H10);
    await expect(repos.idempotencia.salvar(registro, H10)).rejects.toBeInstanceOf(
      ConflitoDeIdempotencia,
    );
    await expect(repos.idempotencia.salvar(registro, H10)).rejects.toBe(falha);

    db.chaveDeIdempotencia.deleteMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 4 });
    await repos.idempotencia.removerDoUsuario('u1');
    expect(await repos.idempotencia.removerExpiradas(H11)).toBe(4);
    expect(db.chaveDeIdempotencia.deleteMany).toHaveBeenLastCalledWith({
      where: { expiraEm: { lte: H11 } },
    });
  });

  it('repassa qualquer outro erro sem disfarçá-lo de horário ocupado', async () => {
    const { db, repos } = criarDbFalso();
    const falha = erroPrisma('P2025');
    db.aula.upsert.mockRejectedValue(falha);

    await expect(repos.aulas.salvar(AULA)).rejects.toBe(falha);
  });

  it('grava a aula pelo id: cria com todos os campos e atualiza sem o id', async () => {
    const { db, repos } = criarDbFalso();

    await repos.aulas.salvar(AULA);

    const { id, ...semId } = AULA;
    expect(db.aula.upsert).toHaveBeenCalledWith({ where: { id }, create: AULA, update: semId });
  });

  it('devolve undefined quando a linha não existe e o registro quando existe', async () => {
    const { db, repos } = criarDbFalso();
    db.aluno.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'ana', nome: 'Ana' });
    db.pacote.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce({ alunoId: 'ana', saldo: 3 });
    db.aula.findUnique.mockResolvedValueOnce(null).mockResolvedValueOnce(AULA);

    expect(await repos.alunos.buscarPorId('ana')).toBeUndefined();
    expect(await repos.alunos.buscarPorId('ana')).toEqual({ id: 'ana', nome: 'Ana' });
    expect(await repos.pacotes.buscarPorAluno('ana')).toBeUndefined();
    expect(await repos.pacotes.buscarPorAluno('ana')).toEqual({ alunoId: 'ana', saldo: 3 });
    expect(await repos.aulas.buscarPorId('a1')).toBeUndefined();
    expect(await repos.aulas.buscarPorId('a1')).toEqual(AULA);
  });

  it('aluno usa upsert, então salvar de novo atualiza', async () => {
    const { db, repos } = criarDbFalso();

    await repos.alunos.salvar({ id: 'ana', nome: 'Ana' });

    expect(db.aluno.upsert).toHaveBeenCalledWith({
      where: { id: 'ana' },
      create: { id: 'ana', nome: 'Ana' },
      update: { nome: 'Ana' },
    });
  });

  it('creditar deixa a soma para o banco (increment), sem ler o saldo antes', async () => {
    const { db, repos } = criarDbFalso();
    db.pacote.upsert.mockResolvedValue({ alunoId: 'ana', saldo: 7 });

    expect(await repos.pacotes.creditar('ana', 4)).toEqual({ alunoId: 'ana', saldo: 7 });

    expect(db.pacote.upsert).toHaveBeenCalledWith({
      where: { alunoId: 'ana' },
      create: { alunoId: 'ana', saldo: 4 },
      update: { saldo: { increment: 4 } },
    });
    expect(db.pacote.findUnique).not.toHaveBeenCalled();
  });

  it('debitar condiciona o decremento a saldo >= 1 na mesma instrução', async () => {
    const { db, repos } = criarDbFalso();
    db.pacote.updateManyAndReturn.mockResolvedValue([{ alunoId: 'ana', saldo: 2 }]);

    expect(await repos.pacotes.debitar('ana')).toEqual({ alunoId: 'ana', saldo: 2 });

    expect(db.pacote.updateManyAndReturn).toHaveBeenCalledWith({
      where: { alunoId: 'ana', saldo: { gte: 1 } },
      data: { saldo: { decrement: 1 } },
    });
  });

  it('debitar lança SaldoInsuficiente quando nenhuma linha foi atualizada (R5)', async () => {
    const { db, repos } = criarDbFalso();
    db.pacote.updateManyAndReturn.mockResolvedValue([]);

    await expect(repos.pacotes.debitar('ana')).rejects.toBeInstanceOf(SaldoInsuficiente);
  });

  it('cancelar só atinge a aula ainda reservada e diz se mudou alguma linha', async () => {
    const { db, repos } = criarDbFalso();
    db.aula.updateMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    expect(await repos.aulas.cancelar('a1')).toBe(true);
    expect(await repos.aulas.cancelar('a1')).toBe(false);

    expect(db.aula.updateMany).toHaveBeenCalledWith({
      where: { id: 'a1', status: 'reservada' },
      data: { status: 'cancelada' },
    });
  });

  it('emTransacao roda o trabalho dentro de $transaction e devolve o resultado dele', async () => {
    const { db, repos } = criarDbFalso();
    db.aula.updateMany.mockResolvedValue({ count: 1 });

    const resultado = await repos.emTransacao((tx) => tx.aulas.cancelar('a1'));

    expect(resultado).toBe(true);
    expect(db.$transaction).toHaveBeenCalledTimes(1);
  });

  it('emTransacao repassa o erro do trabalho, para o Prisma desfazer a transação', async () => {
    const { repos } = criarDbFalso();
    const falha = new Error('falha no meio');

    await expect(repos.emTransacao(() => Promise.reject(falha))).rejects.toBe(falha);
  });

  it('disponibilidade: publica ignorando duplicados e lista como datas em [de, ate)', async () => {
    const { db, repos } = criarDbFalso();
    db.disponibilidade.findMany.mockResolvedValue([{ inicio: H10 }, { inicio: H11 }]);

    await repos.disponibilidade.publicar([H10, H11]);
    const lista = await repos.disponibilidade.listarEntre(H10, new Date('2026-11-21T03:00:00.000Z'));

    expect(db.disponibilidade.createMany).toHaveBeenCalledWith({
      data: [{ inicio: H10 }, { inicio: H11 }],
      skipDuplicates: true,
    });
    expect(db.disponibilidade.findMany).toHaveBeenCalledWith({
      where: { inicio: { gte: H10, lt: new Date('2026-11-21T03:00:00.000Z') } },
      orderBy: { inicio: 'asc' },
    });
    expect(lista).toEqual([H10, H11]);
  });

  it('disponibilidade: retirar apaga pelo início e diz se apagou alguma linha', async () => {
    const { db, repos } = criarDbFalso();
    db.disponibilidade.deleteMany.mockResolvedValueOnce({ count: 1 }).mockResolvedValueOnce({ count: 0 });

    expect(await repos.disponibilidade.retirar(H10)).toBe(true);
    expect(await repos.disponibilidade.retirar(H10)).toBe(false);
    expect(db.disponibilidade.deleteMany).toHaveBeenCalledWith({ where: { inicio: H10 } });
  });

  it('disponibilidade: travar consulta com FOR SHARE e diz se achou o horário', async () => {
    const { db, repos } = criarDbFalso();
    db.$queryRaw.mockResolvedValueOnce([{ '?column?': 1 }]).mockResolvedValueOnce([]);

    expect(await repos.disponibilidade.travar(H10)).toBe(true);
    expect(await repos.disponibilidade.travar(H11)).toBe(false);

    // Tagged template: o 1º argumento são os trechos do SQL; os seguintes, os parâmetros.
    const [trechos, inicio] = db.$queryRaw.mock.calls[0] as [TemplateStringsArray, string];
    expect(trechos.join('?')).toMatch(/FROM "Disponibilidade"[\s\S]*FOR SHARE/);
    expect(inicio).toBe(H10.toISOString());
  });

  it('aulas: lista as que começam em [de, ate) em ordem de início', async () => {
    const { db, repos } = criarDbFalso();
    db.aula.findMany.mockResolvedValue([AULA]);

    const lista = await repos.aulas.listarEntre(H10, H11);

    expect(db.aula.findMany).toHaveBeenCalledWith({
      where: { inicio: { gte: H10, lt: H11 } },
      orderBy: { inicio: 'asc' },
    });
    expect(lista).toEqual([AULA]);
  });
});
