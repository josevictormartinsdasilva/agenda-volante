import { describe, expect, it } from 'vitest';
import { formatarDelta, rotuloDaMovimentacao } from '../../web/js/extrato.js';

describe('extrato de créditos (interface)', () => {
  it('traduz cada tipo de movimentação para texto legível', () => {
    expect(rotuloDaMovimentacao('compra')).toBe('Pacote registrado');
    expect(rotuloDaMovimentacao('reserva')).toBe('Aula reservada');
    expect(rotuloDaMovimentacao('devolucao')).toBe('Crédito devolvido');
    expect(rotuloDaMovimentacao('consumo')).toBe('Cancelada fora do prazo (R6)');
    expect(rotuloDaMovimentacao('exclusao')).toBe('Conta excluída');
  });

  it('formata a variação de saldo com sinal explícito', () => {
    expect(formatarDelta(10)).toBe('+10');
    expect(formatarDelta(1)).toBe('+1');
    expect(formatarDelta(0)).toBe('0');
    expect(formatarDelta(-1)).toBe('-1');
  });
});
