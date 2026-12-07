import { describe, expect, it, vi } from 'vitest';
import {
  AcessoNegado,
  AtualizacaoDeContaInvalida,
  CodigoInvalido,
  ContaNaoEncontrada,
  EmailJaCadastrado,
  MuitasTentativas,
  NaoAutenticado,
  NomeInvalido,
  SenhaIncorreta,
} from '../../src/domain/erros.js';
import { criarAutenticacao } from '../../src/application/autenticacao.js';
import { criarLimitesDeLogin } from '../../src/application/limite-de-tentativas.js';
import { criarRepositoriosEmMemoria } from '../../src/infra/memoria/repositorios-em-memoria.js';
import { gerarCodigoCurto, gerarToken, resumirToken } from '../../src/seguranca/token.js';
import { criarAluno, criarAmbiente, senhasDeTeste, type Ambiente } from '../helpers.js';

const ANA = { nome: 'Ana', email: 'ana@exemplo.com', senha: 'senha-da-ana' };
const H10 = new Date('2026-11-20T13:00:00.000Z'); // futuro em relação ao "agora" de teste
const ONTEM = new Date('2026-11-09T13:00:00.000Z');

async function anaLogada(ambiente: Ambiente) {
  const aluno = await ambiente.autenticacao.cadastrarAluno(ANA);
  const sessao = await ambiente.autenticacao.entrar(ANA);
  const identidade = await ambiente.autenticacao.identificar(sessao.token);
  return { aluno, sessao, identidade };
}

describe('trocarSenha', () => {
  it('com a senha atual certa troca a senha e derruba as outras sessões, menos a atual', async () => {
    const ambiente = criarAmbiente();
    const { sessao, identidade } = await anaLogada(ambiente);
    const outroAparelho = await ambiente.autenticacao.entrar(ANA);

    await ambiente.autenticacao.trocarSenha({
      usuarioId: identidade.usuarioId,
      senhaAtual: ANA.senha,
      novaSenha: 'senha-nova-da-ana',
      tokenAtual: sessao.token,
    });

    await expect(ambiente.autenticacao.identificar(sessao.token)).resolves.toBeDefined();
    await expect(ambiente.autenticacao.identificar(outroAparelho.token)).rejects.toBeInstanceOf(
      NaoAutenticado,
    );
    await expect(ambiente.autenticacao.entrar(ANA)).rejects.toThrow();
    await expect(
      ambiente.autenticacao.entrar({ email: ANA.email, senha: 'senha-nova-da-ana' }),
    ).resolves.toMatchObject({ papel: 'aluno' });
  });

  it('com a senha atual errada recusa e não troca nada', async () => {
    const ambiente = criarAmbiente();
    const { identidade } = await anaLogada(ambiente);

    await expect(
      ambiente.autenticacao.trocarSenha({
        usuarioId: identidade.usuarioId,
        senhaAtual: 'chute',
        novaSenha: 'senha-nova-da-ana',
      }),
    ).rejects.toBeInstanceOf(SenhaIncorreta);

    await expect(ambiente.autenticacao.entrar(ANA)).resolves.toMatchObject({ papel: 'aluno' });
  });

  it('erros da senha atual contam no mesmo limite do login', async () => {
    const ambiente = criarAmbiente();
    const { identidade } = await anaLogada(ambiente);
    const trocar = () =>
      ambiente.autenticacao
        .trocarSenha({ usuarioId: identidade.usuarioId, senhaAtual: 'chute', novaSenha: 'x'.repeat(8) })
        .catch((erro: unknown) => erro);

    for (let i = 0; i < 5; i++) expect(await trocar()).toBeInstanceOf(SenhaIncorreta);

    expect(await trocar()).toBeInstanceOf(MuitasTentativas);
  });
});

describe('código de redefinição gerado pelo instrutor', () => {
  it('gera um código legível, de uso único, que vale 1 hora', async () => {
    const ambiente = criarAmbiente(new Date('2026-11-10T12:00:00.000Z'));
    const { aluno } = await anaLogada(ambiente);

    const { codigo, expiraEm } = await ambiente.autenticacao.gerarCodigoDeRedefinicao(aluno.id);

    expect(codigo).toMatch(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    expect(expiraEm).toEqual(new Date('2026-11-10T13:00:00.000Z'));
  });

  it('o aluno usa o código para criar senha nova, e todas as sessões dele caem', async () => {
    const ambiente = criarAmbiente();
    const { aluno, sessao } = await anaLogada(ambiente);
    const { codigo } = await ambiente.autenticacao.gerarCodigoDeRedefinicao(aluno.id);

    await ambiente.autenticacao.redefinirSenha({
      email: ANA.email,
      codigo: codigo.toLowerCase().replace('-', ' '), // como alguém digitaria
      novaSenha: 'senha-nova-da-ana',
    });

    await expect(ambiente.autenticacao.identificar(sessao.token)).rejects.toBeInstanceOf(
      NaoAutenticado,
    );
    await expect(
      ambiente.autenticacao.entrar({ email: ANA.email, senha: 'senha-nova-da-ana' }),
    ).resolves.toMatchObject({ papel: 'aluno' });
  });

  it('o código só serve uma vez', async () => {
    const ambiente = criarAmbiente();
    const { aluno } = await anaLogada(ambiente);
    const { codigo } = await ambiente.autenticacao.gerarCodigoDeRedefinicao(aluno.id);
    const redefinir = () =>
      ambiente.autenticacao.redefinirSenha({ email: ANA.email, codigo, novaSenha: 'senha-nova-da-ana' });

    await redefinir();

    await expect(redefinir()).rejects.toBeInstanceOf(CodigoInvalido);
  });

  it('de dois usos simultâneos do mesmo código, só um passa', async () => {
    const ambiente = criarAmbiente();
    const { aluno } = await anaLogada(ambiente);
    const { codigo } = await ambiente.autenticacao.gerarCodigoDeRedefinicao(aluno.id);

    const resultados = await Promise.allSettled([
      ambiente.autenticacao.redefinirSenha({ email: ANA.email, codigo, novaSenha: 'primeira-senha' }),
      ambiente.autenticacao.redefinirSenha({ email: ANA.email, codigo, novaSenha: 'segunda-senha' }),
    ]);

    expect(resultados.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  });

  it('recusa código vencido, código de outro aluno e código errado, sem trocar a senha', async () => {
    const ambiente = criarAmbiente(new Date('2026-11-10T12:00:00.000Z'));
    const { aluno } = await anaLogada(ambiente);
    const bia = await ambiente.autenticacao.cadastrarAluno({
      nome: 'Bia',
      email: 'bia@exemplo.com',
      senha: 'senha-da-bia',
    });
    const daAna = await ambiente.autenticacao.gerarCodigoDeRedefinicao(aluno.id);
    const daBia = await ambiente.autenticacao.gerarCodigoDeRedefinicao(bia.id);
    const redefinir = (codigo: string) =>
      ambiente.autenticacao
        .redefinirSenha({ email: ANA.email, codigo, novaSenha: 'senha-nova-da-ana' })
        .catch((erro: unknown) => erro);

    expect(await redefinir(daBia.codigo)).toBeInstanceOf(CodigoInvalido);
    expect(await redefinir('AAAA-AAAA')).toBeInstanceOf(CodigoInvalido);
    ambiente.relogio.agora = new Date('2026-11-10T13:00:00.000Z'); // venceu agora
    expect(await redefinir(daAna.codigo)).toBeInstanceOf(CodigoInvalido);

    await expect(ambiente.autenticacao.entrar(ANA)).resolves.toMatchObject({ papel: 'aluno' });
  });

  it('um código novo invalida o anterior', async () => {
    const ambiente = criarAmbiente();
    const { aluno } = await anaLogada(ambiente);
    const antigo = await ambiente.autenticacao.gerarCodigoDeRedefinicao(aluno.id);
    await ambiente.autenticacao.gerarCodigoDeRedefinicao(aluno.id);

    await expect(
      ambiente.autenticacao.redefinirSenha({
        email: ANA.email,
        codigo: antigo.codigo,
        novaSenha: 'senha-nova-da-ana',
      }),
    ).rejects.toBeInstanceOf(CodigoInvalido);
  });

  it('e-mail sem conta responde igual a código errado', async () => {
    const { autenticacao } = criarAmbiente();

    await expect(
      autenticacao.redefinirSenha({ email: 'ninguem@exemplo.com', codigo: 'AAAA-AAAA', novaSenha: 'x'.repeat(8) }),
    ).rejects.toBeInstanceOf(CodigoInvalido);
  });

  it('não calcula hash de senha quando o código é inválido ou expirado (sem vazamento por tempo)', async () => {
    const gerarHash = vi.fn(senhasDeTeste.gerarHash);
    const agora = { valor: new Date('2026-11-10T12:00:00.000Z') };
    let seq = 0;
    const autenticacao = criarAutenticacao({
      repositorios: criarRepositoriosEmMemoria(),
      senhas: { gerarHash, conferir: senhasDeTeste.conferir },
      tokens: { gerar: gerarToken, resumir: resumirToken, gerarCodigo: gerarCodigoCurto },
      sessaoDuracaoHoras: 24,
      codigoDuracaoMinutos: 60,
      limites: criarLimitesDeLogin(
        { maxTentativasPorEmail: 5, maxTentativasPorOrigem: 20, janelaMinutos: 15 },
        () => agora.valor,
      ),
      agora: () => agora.valor,
      gerarId: () => `id-${++seq}`,
    });
    const aluno = await autenticacao.cadastrarAluno(ANA);
    const { codigo } = await autenticacao.gerarCodigoDeRedefinicao(aluno.id);
    gerarHash.mockClear();

    await expect(
      autenticacao.redefinirSenha({ email: 'ninguem@exemplo.com', codigo: 'AAAA-AAAA', novaSenha: 'x'.repeat(8) }),
    ).rejects.toBeInstanceOf(CodigoInvalido);
    await expect(
      autenticacao.redefinirSenha({ email: ANA.email, codigo: 'AAAA-AAAA', novaSenha: 'x'.repeat(8) }),
    ).rejects.toBeInstanceOf(CodigoInvalido);
    agora.valor = new Date('2026-11-10T13:00:00.000Z');
    await expect(
      autenticacao.redefinirSenha({ email: ANA.email, codigo, novaSenha: 'x'.repeat(8) }),
    ).rejects.toBeInstanceOf(CodigoInvalido);

    expect(gerarHash).not.toHaveBeenCalled();
  });

  it('limparCodigosExpirados remove só os códigos vencidos e devolve quantos foram', async () => {
    const ambiente = criarAmbiente(new Date('2026-11-10T12:00:00.000Z'));
    const ana = await ambiente.autenticacao.cadastrarAluno(ANA);
    const bia = await ambiente.autenticacao.cadastrarAluno({
      nome: 'Bia',
      email: 'bia@exemplo.com',
      senha: 'senha-da-bia',
    });
    await ambiente.autenticacao.gerarCodigoDeRedefinicao(ana.id);
    ambiente.relogio.agora = new Date('2026-11-10T12:30:00.000Z');
    const daBia = await ambiente.autenticacao.gerarCodigoDeRedefinicao(bia.id);

    ambiente.relogio.agora = new Date('2026-11-10T13:00:00.000Z');
    expect(await ambiente.autenticacao.limparCodigosExpirados()).toBe(1);

    await expect(
      ambiente.autenticacao.redefinirSenha({
        email: 'bia@exemplo.com',
        codigo: daBia.codigo,
        novaSenha: 'senha-nova-da-bia',
      }),
    ).resolves.toBeUndefined();
  });

  it('tentativas de código contam no limite: 5 erros por e-mail bloqueiam', async () => {
    const ambiente = criarAmbiente();
    await anaLogada(ambiente);
    const errar = () =>
      ambiente.autenticacao
        .redefinirSenha({ email: ANA.email, codigo: 'AAAA-AAAA', novaSenha: 'x'.repeat(8) })
        .catch((erro: unknown) => erro);

    for (let i = 0; i < 5; i++) expect(await errar()).toBeInstanceOf(CodigoInvalido);

    expect(await errar()).toBeInstanceOf(MuitasTentativas);
  });

  it('aluno sem conta de acesso: não há para quem gerar código', async () => {
    const ambiente = criarAmbiente();
    const semConta = await criarAluno(ambiente, 'Bia');

    await expect(ambiente.autenticacao.gerarCodigoDeRedefinicao(semConta.id)).rejects.toBeInstanceOf(
      ContaNaoEncontrada,
    );
  });
});

describe('gancho para a recuperação por e-mail (sem rota ainda)', () => {
  it('com um canal de envio configurado, manda o código ao dono do e-mail', async () => {
    const enviar = vi.fn(async () => {});
    const ambiente = criarAmbiente(new Date('2026-11-10T12:00:00.000Z'), { enviar });
    await anaLogada(ambiente);

    await ambiente.autenticacao.solicitarRedefinicaoPorEmail('ANA@exemplo.com');

    expect(enviar).toHaveBeenCalledWith({
      email: 'ana@exemplo.com',
      codigo: expect.stringMatching(/^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/),
      expiraEm: new Date('2026-11-10T13:00:00.000Z'),
    });
    const { codigo } = (enviar.mock.calls[0] as unknown as [{ codigo: string }])[0];
    await expect(
      ambiente.autenticacao.redefinirSenha({ email: ANA.email, codigo, novaSenha: 'senha-nova-da-ana' }),
    ).resolves.toBeUndefined();
  });

  it('e-mail sem conta não envia nada e não dá erro (não revela quem tem conta)', async () => {
    const enviar = vi.fn(async () => {});
    const { autenticacao } = criarAmbiente(undefined, { enviar });

    await expect(autenticacao.solicitarRedefinicaoPorEmail('ninguem@exemplo.com')).resolves.toBeUndefined();
    expect(enviar).not.toHaveBeenCalled();
  });

  it('sem canal de envio configurado, recusa em vez de fingir que enviou', async () => {
    const { autenticacao } = criarAmbiente();

    await expect(autenticacao.solicitarRedefinicaoPorEmail(ANA.email)).rejects.toThrow(
      /não configurad/,
    );
  });
});

describe('excluirConta (aluno)', () => {
  it('com a senha certa: apaga conta e sessões, anonimiza o nome e libera os horários futuros', async () => {
    const ambiente = criarAmbiente();
    const { aluno, sessao, identidade } = await anaLogada(ambiente);
    await ambiente.casos.registrarPacote(aluno.id, 2);
    await ambiente.casos.publicarDisponibilidade([H10]);
    const { aula: futura } = await ambiente.casos.reservarAula(aluno.id, H10);
    await ambiente.repositorios.aulas.salvar({
      id: 'aula-passada',
      alunoId: aluno.id,
      inicio: ONTEM,
      fim: new Date(ONTEM.getTime() + 50 * 60_000),
      status: 'reservada',
    });

    await ambiente.autenticacao.excluirConta({ usuarioId: identidade.usuarioId, senha: ANA.senha });

    expect(await ambiente.repositorios.usuarios.buscarPorEmail(ANA.email)).toBeUndefined();
    await expect(ambiente.autenticacao.identificar(sessao.token)).rejects.toBeInstanceOf(NaoAutenticado);
    expect(await ambiente.repositorios.alunos.buscarPorId(aluno.id)).toEqual({
      id: aluno.id,
      nome: 'Aluno removido',
    });
    expect(await ambiente.repositorios.pacotes.buscarPorAluno(aluno.id)).toBeUndefined();
    const extrato = await ambiente.casos.extratoDoAluno(aluno.id);
    expect(extrato.saldo).toBe(0);
    expect(extrato.movimentacoes[0]).toMatchObject({
      tipo: 'exclusao',
      delta: -1,
      saldoApos: 0,
      aulaId: null,
    });
    expect(extrato.movimentacoes.reduce((s, m) => s + m.delta, 0)).toBe(0);
    expect((await ambiente.repositorios.aulas.buscarPorId(futura.id))?.status).toBe('cancelada');
    expect(await ambiente.casos.consultarHorariosLivres('2026-11-20')).toEqual([H10]);
    // O histórico do que já aconteceu fica com o instrutor, sem o nome.
    expect((await ambiente.repositorios.aulas.buscarPorId('aula-passada'))?.status).toBe('reservada');
  });

  it('o e-mail fica livre para uma conta nova', async () => {
    const ambiente = criarAmbiente();
    const { identidade } = await anaLogada(ambiente);

    await ambiente.autenticacao.excluirConta({ usuarioId: identidade.usuarioId, senha: ANA.senha });

    await expect(ambiente.autenticacao.cadastrarAluno(ANA)).resolves.toMatchObject({ email: ANA.email });
  });

  it('com a senha errada recusa e não apaga nada', async () => {
    const ambiente = criarAmbiente();
    const { identidade } = await anaLogada(ambiente);

    await expect(
      ambiente.autenticacao.excluirConta({ usuarioId: identidade.usuarioId, senha: 'chute' }),
    ).rejects.toBeInstanceOf(SenhaIncorreta);

    expect(await ambiente.repositorios.usuarios.buscarPorEmail(ANA.email)).toBeDefined();
  });

  it('instrutor e administrador não se excluem por aqui', async () => {
    const ambiente = criarAmbiente();
    const conta = await ambiente.autenticacao.cadastrarInstrutor({
      email: 'instrutor@exemplo.com',
      senha: 'senha-do-instrutor',
    });

    await expect(
      ambiente.autenticacao.excluirConta({ usuarioId: conta.id, senha: 'senha-do-instrutor' }),
    ).rejects.toBeInstanceOf(AcessoNegado);
  });
});

describe('exportarDados e atualizarConta (LGPD)', () => {
  it('exporta perfil, saldo, aulas e movimentações do aluno sem senha nem token', async () => {
    const ambiente = criarAmbiente(new Date('2026-11-10T12:00:00.000Z'));
    const { aluno, identidade } = await anaLogada(ambiente);
    await ambiente.casos.registrarPacote(aluno.id, 2);
    await ambiente.casos.publicarDisponibilidade([H10]);
    const { aula } = await ambiente.casos.reservarAula(aluno.id, H10);

    const dados = await ambiente.autenticacao.exportarDados(identidade.usuarioId);

    expect(dados).toMatchObject({
      exportadoEm: new Date('2026-11-10T12:00:00.000Z'),
      conta: { id: identidade.usuarioId, email: ANA.email, papel: 'aluno', nome: 'Ana' },
      saldo: 1,
      aulas: [aula],
    });
    expect(dados.movimentacoes).toHaveLength(2);
    expect(JSON.stringify(dados)).not.toContain('senha');
    expect(JSON.stringify(dados)).not.toContain('hash');
  });

  it('exporta conta de instrutor com nome e saldo nulos e listas vazias', async () => {
    const ambiente = criarAmbiente(new Date('2026-11-10T12:00:00.000Z'));
    const instrutor = await ambiente.autenticacao.cadastrarInstrutor({
      email: 'instrutor@exemplo.com',
      senha: 'senha-do-instrutor',
    });

    expect(await ambiente.autenticacao.exportarDados(instrutor.id)).toEqual({
      exportadoEm: new Date('2026-11-10T12:00:00.000Z'),
      conta: { id: instrutor.id, email: 'instrutor@exemplo.com', papel: 'instrutor', nome: null },
      saldo: null,
      aulas: [],
      movimentacoes: [],
    });
  });

  it('aluno atualiza o próprio nome (com trim) sem precisar de senha; recusa nome em branco', async () => {
    const ambiente = criarAmbiente();
    const { aluno, identidade } = await anaLogada(ambiente);

    const perfil = await ambiente.autenticacao.atualizarConta({
      usuarioId: identidade.usuarioId,
      nome: '  Ana Clara  ',
    });

    expect(perfil).toEqual({
      id: identidade.usuarioId,
      email: ANA.email,
      papel: 'aluno',
      nome: 'Ana Clara',
    });
    expect(await ambiente.repositorios.alunos.buscarPorId(aluno.id)).toEqual({
      id: aluno.id,
      nome: 'Ana Clara',
    });

    await expect(
      ambiente.autenticacao.atualizarConta({ usuarioId: identidade.usuarioId, nome: '   ' }),
    ).rejects.toBeInstanceOf(NomeInvalido);
  });

  it('trocar e-mail exige senha atual, derruba outras sessões e invalida código pendente', async () => {
    const ambiente = criarAmbiente();
    const { aluno, sessao, identidade } = await anaLogada(ambiente);
    const outroAparelho = await ambiente.autenticacao.entrar(ANA);
    const { codigo } = await ambiente.autenticacao.gerarCodigoDeRedefinicao(aluno.id);

    await expect(
      ambiente.autenticacao.atualizarConta({
        usuarioId: identidade.usuarioId,
        email: 'nova@exemplo.com',
      }),
    ).rejects.toBeInstanceOf(AtualizacaoDeContaInvalida);

    await expect(
      ambiente.autenticacao.atualizarConta({
        usuarioId: identidade.usuarioId,
        email: 'nova@exemplo.com',
        senhaAtual: 'chute',
      }),
    ).rejects.toBeInstanceOf(SenhaIncorreta);

    const perfil = await ambiente.autenticacao.atualizarConta({
      usuarioId: identidade.usuarioId,
      email: '  Nova@Exemplo.COM ',
      senhaAtual: ANA.senha,
      tokenAtual: sessao.token,
    });

    expect(perfil.email).toBe('nova@exemplo.com');
    await expect(ambiente.autenticacao.identificar(sessao.token)).resolves.toBeDefined();
    await expect(ambiente.autenticacao.identificar(outroAparelho.token)).rejects.toBeInstanceOf(
      NaoAutenticado,
    );
    await expect(
      ambiente.autenticacao.redefinirSenha({
        email: 'nova@exemplo.com',
        codigo,
        novaSenha: 'outra-senha-longa',
      }),
    ).rejects.toBeInstanceOf(CodigoInvalido);
  });

  it('recusa pedido vazio, nome em conta de instrutor e e-mail já em uso', async () => {
    const ambiente = criarAmbiente();
    const { identidade } = await anaLogada(ambiente);
    const instrutor = await ambiente.autenticacao.cadastrarInstrutor({
      email: 'instrutor@exemplo.com',
      senha: 'senha-do-instrutor',
    });

    await expect(
      ambiente.autenticacao.atualizarConta({ usuarioId: identidade.usuarioId }),
    ).rejects.toBeInstanceOf(AtualizacaoDeContaInvalida);
    await expect(
      ambiente.autenticacao.atualizarConta({ usuarioId: instrutor.id, nome: 'Prof' }),
    ).rejects.toBeInstanceOf(AtualizacaoDeContaInvalida);
    await expect(
      ambiente.autenticacao.atualizarConta({
        usuarioId: identidade.usuarioId,
        email: 'instrutor@exemplo.com',
        senhaAtual: ANA.senha,
      }),
    ).rejects.toBeInstanceOf(EmailJaCadastrado);
  });
});

describe('aulasDoAluno (minhas aulas)', () => {
  it('lista as aulas do aluno em ordem, com status, e o saldo', async () => {
    const ambiente = criarAmbiente();
    const ana = await criarAluno(ambiente, 'Ana');
    const bia = await criarAluno(ambiente, 'Bia');
    const H11 = new Date('2026-11-20T14:00:00.000Z');
    const H12 = new Date('2026-11-20T15:00:00.000Z');
    await ambiente.casos.registrarPacote(ana.id, 3);
    await ambiente.casos.registrarPacote(bia.id, 1);
    await ambiente.casos.publicarDisponibilidade([H10, H11, H12]);
    const segunda = await ambiente.casos.reservarAula(ana.id, H11);
    const primeira = await ambiente.casos.reservarAula(ana.id, H10);
    await ambiente.casos.reservarAula(bia.id, H12);
    await ambiente.casos.cancelarAula(segunda.aula.id);

    const minhas = await ambiente.casos.aulasDoAluno(ana.id);

    expect(minhas.saldo).toBe(2); // 3 - 2 reservas + 1 devolvido no cancelamento
    expect(minhas.aulas.map((a) => [a.id, a.status])).toEqual([
      [primeira.aula.id, 'reservada'],
      [segunda.aula.id, 'cancelada'],
    ]);
  });

  it('aluno sem pacote nem aulas: saldo zero e lista vazia', async () => {
    const ambiente = criarAmbiente();
    const ana = await criarAluno(ambiente, 'Ana');

    expect(await ambiente.casos.aulasDoAluno(ana.id)).toEqual({ saldo: 0, aulas: [] });
  });
});
