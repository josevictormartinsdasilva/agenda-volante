// Cliente da API usado pela interface. A sessão vai no cookie HttpOnly que o login grava:
// este código nunca vê o token (ADR 0006).

/** Erro devolvido pela API, com o status HTTP e a mensagem em português. */
export class ErroDaApi extends Error {
  /**
   * @param {number} status 0 quando nem chegou ao servidor
   * @param {string} mensagem
   */
  constructor(status, mensagem) {
    super(mensagem);
    this.name = 'ErroDaApi';
    this.status = status;
  }
}

/**
 * Gera uma Idempotency-Key única. Usa `crypto.randomUUID` em contextos seguros (HTTPS/localhost)
 * e `crypto.getRandomValues` como alternativa em HTTP na rede local.
 * @returns {string}
 */
export function gerarChaveDeIdempotencia() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * @param {typeof fetch} buscar o `fetch` do navegador; nos testes, um falso
 */
export function criarApi(buscar) {
  return {
    /**
     * @param {'GET' | 'POST' | 'PATCH' | 'DELETE'} metodo
     * @param {string} caminho
     * @param {object} [corpo]
     * @param {Record<string, string>} [cabecalhos]
     * @returns {Promise<any>} o JSON da resposta, ou undefined no 204
     */
    async chamar(metodo, caminho, corpo, cabecalhos) {
      let resposta;
      try {
        /** @type {Record<string, string>} */
        // Sem corpo, sem content-type: o Fastify recusa "application/json" vazio.
        const headers = corpo === undefined ? {} : { 'content-type': 'application/json' };
        if (cabecalhos) Object.assign(headers, cabecalhos);
        resposta = await buscar(caminho, {
          method: metodo,
          credentials: 'same-origin',
          headers,
          body: corpo === undefined ? undefined : JSON.stringify(corpo),
        });
      } catch {
        throw new ErroDaApi(0, 'Sem conexão com o servidor. Confira a internet e tente de novo.');
      }

      if (resposta.status === 204) return undefined;
      if (resposta.ok) return resposta.json();

      const mensagem = await resposta
        .json()
        .then((corpoDoErro) => corpoDoErro?.erro)
        .catch(() => undefined);
      throw new ErroDaApi(
        resposta.status,
        mensagem ?? `Algo deu errado (${resposta.status}). Tente de novo.`,
      );
    },
  };
}
