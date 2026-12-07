import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { criarApp } from '../helpers.js';

const H10 = '2026-11-20T13:00:00.000Z'; // 10h em Fortaleza
const H11 = '2026-11-20T14:00:00.000Z';

type Cabecalho = { authorization: string };

describe('fluxo principal pela API', () => {
  let app: FastifyInstance;
  let teste: ReturnType<typeof criarApp>;
  let instrutor: Cabecalho;

  beforeEach(async () => {
    teste = criarApp();
    app = teste.app;
    instrutor = await teste.comoInstrutor();
  });
  afterEach(() => app.close());

  /** Aluno com conta e login, e pacote registrado pelo instrutor. */
  async function alunoComPacote(quantidade: number) {
    const aluno = await teste.comoAluno();
    await app.inject({
      method: 'POST',
      url: `/alunos/${aluno.alunoId}/pacote`,
      headers: instrutor,
      payload: { quantidade },
    });
    return aluno;
  }

  const publicar = (inicios: string[]) =>
    app.inject({ method: 'POST', url: '/disponibilidades', headers: instrutor, payload: { inicios } });

  const reservar = (headers: Cabecalho, inicio: string) =>
    app.inject({ method: 'POST', url: '/aulas', headers, payload: { inicio } });

  it('publica, consulta, reserva, vê a agenda e cancela devolvendo o crédito', async () => {
    const aluno = await alunoComPacote(2);

    expect((await publicar([H10, H11])).statusCode).toBe(204);

    const livres = await app.inject({
      method: 'GET',
      url: '/horarios-livres?data=2026-11-20',
      headers: aluno.headers,
    });
    expect(livres.statusCode).toBe(200);
    expect(livres.json()).toEqual({ data: '2026-11-20', horarios: [H10, H11] });

    const reserva = await reservar(aluno.headers, H10);
    expect(reserva.statusCode).toBe(201);
    const { aula, pacote } = reserva.json<{
      aula: { id: string; alunoId: string; inicio: string; fim: string; status: string };
      pacote: { saldo: number };
    }>();
    expect(aula).toMatchObject({
      alunoId: aluno.alunoId, // veio da sessão, não do corpo
      inicio: H10,
      fim: '2026-11-20T13:50:00.000Z',
      status: 'reservada',
    });
    expect(pacote.saldo).toBe(1);

    const restantes = await app.inject({
      method: 'GET',
      url: '/horarios-livres?data=2026-11-20',
      headers: aluno.headers,
    });
    expect(restantes.json()).toEqual({ data: '2026-11-20', horarios: [H11] });

    const agenda = await app.inject({ method: 'GET', url: '/agenda?data=2026-11-20', headers: instrutor });
    expect(agenda.statusCode).toBe(200);
    expect(agenda.json<{ aulas: { id: string }[] }>().aulas.map((a) => a.id)).toEqual([aula.id]);

    const cancelamento = await app.inject({
      method: 'POST',
      url: `/aulas/${aula.id}/cancelar`,
      headers: aluno.headers,
    });
    expect(cancelamento.statusCode).toBe(200);
    expect(cancelamento.json()).toMatchObject({
      aula: { id: aula.id, status: 'cancelada' },
      pacote: { alunoId: aluno.alunoId, saldo: 2 },
      creditoDevolvido: true,
    });

    const agendaDepois = await app.inject({
      method: 'GET',
      url: '/agenda?data=2026-11-20',
      headers: instrutor,
    });
    expect(agendaDepois.json()).toEqual({ data: '2026-11-20', aulas: [] });
  });

  it('responde 409 quando o horário já está reservado', async () => {
    const aluno = await alunoComPacote(2);
    await publicar([H10]);
    await reservar(aluno.headers, H10);

    const segunda = await reservar(aluno.headers, H10);

    expect(segunda.statusCode).toBe(409);
    expect(segunda.json()).toEqual({ erro: 'Esse horário já está reservado' });
  });

  it('responde 422 quando falta saldo', async () => {
    const aluno = await alunoComPacote(1);
    await publicar([H10, H11]);
    await reservar(aluno.headers, H10);

    const semSaldo = await reservar(aluno.headers, H11);

    expect(semSaldo.statusCode).toBe(422);
    expect(semSaldo.json()).toEqual({ erro: 'Saldo de aulas insuficiente no pacote' });
  });

  it('responde 422 ao tentar cancelar uma aula que já começou ou já passou', async () => {
    const aluno = await alunoComPacote(1);
    const daqui1h = '2026-11-10T13:00:00.000Z';
    await publicar([daqui1h]);
    const reserva = await reservar(aluno.headers, daqui1h);
    const { aula } = reserva.json<{ aula: { id: string } }>();
    teste.ambiente.relogio.agora = new Date(daqui1h);

    const cancelamento = await app.inject({
      method: 'POST',
      url: `/aulas/${aula.id}/cancelar`,
      headers: aluno.headers,
    });

    expect(cancelamento.statusCode).toBe(422);
    expect(cancelamento.json()).toEqual({
      erro: 'Não é possível cancelar uma aula que já começou ou já passou',
    });
  });

  it('responde 400 para pacote acima do limite e excesso de horários na publicação', async () => {
    const aluno = await teste.comoAluno();

    const pacoteGrande = await app.inject({
      method: 'POST',
      url: `/alunos/${aluno.alunoId}/pacote`,
      headers: instrutor,
      payload: { quantidade: 1001 },
    });
    const muitosHorarios = await publicar(
      Array.from({ length: 501 }, (_, i) => new Date(Date.parse(H10) + i * 3_600_000).toISOString()),
    );

    expect(pacoteGrande.statusCode).toBe(400);
    expect(muitosHorarios.statusCode).toBe(400);
  });

  it('responde 404 para aula inexistente e 400 para dados inválidos', async () => {
    const naoExiste = await app.inject({
      method: 'POST',
      url: '/aulas/fantasma/cancelar',
      headers: instrutor,
    });
    expect(naoExiste.statusCode).toBe(404);

    const dataRuim = await app.inject({ method: 'GET', url: '/agenda?data=amanha', headers: instrutor });
    expect(dataRuim.statusCode).toBe(400);

    const corpoRuim = await app.inject({ method: 'POST', url: '/alunos', payload: { nome: '' } });
    expect(corpoRuim.statusCode).toBe(400);
  });
  describe('retirar horário', () => {
    const retirar = (headers: Cabecalho, payload: object) =>
      app.inject({ method: 'POST', url: '/disponibilidades/retirar', headers, payload });

    it('retira o horário livre e ele some dos horários livres', async () => {
      await publicar([H10, H11]);

      const retirada = await retirar(instrutor, { inicio: H10 });

      expect(retirada.statusCode).toBe(200);
      expect(retirada.json()).toEqual({ aulaCancelada: null });
      const livres = await app.inject({
        method: 'GET',
        url: '/horarios-livres?data=2026-11-20',
        headers: instrutor,
      });
      expect(livres.json()).toEqual({ data: '2026-11-20', horarios: [H11] });
    });

    it('com aula reservada responde 409; confirmado, cancela e devolve o crédito', async () => {
      const aluno = await alunoComPacote(1);
      await publicar([H10]);
      await reservar(aluno.headers, H10);

      const semConfirmar = await retirar(instrutor, { inicio: H10 });
      expect(semConfirmar.statusCode).toBe(409);

      const confirmado = await retirar(instrutor, { inicio: H10, cancelarAula: true });
      expect(confirmado.statusCode).toBe(200);
      expect(confirmado.json()).toMatchObject({
        aulaCancelada: { alunoId: aluno.alunoId, inicio: H10, status: 'cancelada' },
      });
      const minhas = await app.inject({ method: 'GET', url: '/minhas-aulas', headers: aluno.headers });
      expect(minhas.json()).toMatchObject({ saldo: 1, aulas: [{ status: 'cancelada' }] });
    });

    it('só o instrutor retira; horário não publicado responde 422', async () => {
      const aluno = await teste.comoAluno();
      await publicar([H10]);

      expect((await retirar(aluno.headers, { inicio: H10 })).statusCode).toBe(403);
      expect((await retirar(instrutor, { inicio: H11 })).statusCode).toBe(422);
    });
  });

  describe('extrato de créditos', () => {
    it('aluno consulta o próprio extrato e instrutor consulta o de qualquer aluno', async () => {
      const aluno = await alunoComPacote(2);
      await publicar([H10]);
      const reserva = await reservar(aluno.headers, H10);
      const { aula } = reserva.json<{ aula: { id: string } }>();

      const doAluno = await app.inject({ method: 'GET', url: '/meu-extrato', headers: aluno.headers });
      const doInstrutor = await app.inject({
        method: 'GET',
        url: `/alunos/${aluno.alunoId}/extrato`,
        headers: instrutor,
      });

      expect(doAluno.statusCode).toBe(200);
      expect(doInstrutor.statusCode).toBe(200);
      expect(doAluno.json()).toEqual(doInstrutor.json());
      expect(doAluno.json()).toMatchObject({
        saldo: 1,
        movimentacoes: [
          { tipo: 'reserva', delta: -1, saldoApos: 1, aulaId: aula.id },
          { tipo: 'compra', delta: 2, saldoApos: 2, aulaId: null },
        ],
      });
    });

    it('protege papéis (403) e responde 404 para aluno inexistente', async () => {
      const aluno = await teste.comoAluno();

      expect((await app.inject({ method: 'GET', url: '/meu-extrato', headers: instrutor })).statusCode).toBe(403);
      expect(
        (await app.inject({ method: 'GET', url: `/alunos/${aluno.alunoId}/extrato`, headers: aluno.headers }))
          .statusCode,
      ).toBe(403);
      expect(
        (await app.inject({ method: 'GET', url: '/alunos/fantasma/extrato', headers: instrutor })).statusCode,
      ).toBe(404);
    });
  });

  describe('idempotência em POST /aulas', () => {
    it('reenvio com a mesma Idempotency-Key devolve 201 com a reserva original sem debitar duas vezes', async () => {
      const aluno = await alunoComPacote(2);
      await publicar([H10, H11]);

      const primeira = await app.inject({
        method: 'POST',
        url: '/aulas',
        headers: { ...aluno.headers, 'idempotency-key': 'req-123' },
        payload: { inicio: H10 },
      });
      const reenvio = await app.inject({
        method: 'POST',
        url: '/aulas',
        headers: { ...aluno.headers, 'idempotency-key': 'req-123' },
        payload: { inicio: H10 },
      });
      const conflito = await app.inject({
        method: 'POST',
        url: '/aulas',
        headers: { ...aluno.headers, 'idempotency-key': 'req-123' },
        payload: { inicio: H11 },
      });
      const emBranco = await app.inject({
        method: 'POST',
        url: '/aulas',
        headers: { ...aluno.headers, 'idempotency-key': '   ' },
        payload: { inicio: H11 },
      });

      expect(primeira.statusCode).toBe(201);
      expect(reenvio.statusCode).toBe(201);
      expect(reenvio.json()).toEqual(primeira.json());
      expect(conflito.statusCode).toBe(409);
      expect(conflito.json()).toEqual({
        erro: 'Essa chave de idempotência já foi usada para outro pedido',
      });
      expect(emBranco.statusCode).toBe(400);
      expect(emBranco.json()).toEqual({ erro: 'Chave de idempotência inválida' });
    });
  });
});
