// Formatação pura do extrato de créditos. Testada em tests/web/extrato.test.ts.

/**
 * @typedef {'compra' | 'reserva' | 'devolucao' | 'consumo' | 'exclusao'} TipoMovimentacao
 * @typedef {{
 *   id: string,
 *   alunoId: string,
 *   tipo: TipoMovimentacao,
 *   delta: number,
 *   saldoApos: number,
 *   aulaId: string | null,
 *   ocorridaEm: string,
 * }} MovimentacaoDeCredito
 */

/** @type {Record<TipoMovimentacao, string>} */
const ROTULOS = {
  compra: 'Pacote registrado',
  reserva: 'Aula reservada',
  devolucao: 'Crédito devolvido',
  consumo: 'Cancelada fora do prazo (R6)',
  exclusao: 'Conta excluída',
};

/**
 * Texto legível do motivo da movimentação.
 * @param {TipoMovimentacao} tipo
 * @returns {string}
 */
export function rotuloDaMovimentacao(tipo) {
  return ROTULOS[tipo] ?? tipo;
}

/**
 * Sinal explícito da variação de saldo (+10, -1, 0).
 * @param {number} delta
 * @returns {string}
 */
export function formatarDelta(delta) {
  return delta > 0 ? `+${delta}` : String(delta);
}
