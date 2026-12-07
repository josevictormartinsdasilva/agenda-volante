// Telas do administrador: cadastrar e listar instrutores, e conta própria.

import { telaConta } from './conta.js';
import { api, el, estado, formulario, navegacao, recarregar } from './ui.js';

/** @typedef {import('./ui.js').Filho} Filho */
/** @typedef {{ id: string, email: string }} InstrutorDaLista */

/** @type {Array<[string, string]>} */
const ITENS = [
  ['#/admin', 'Instrutores'],
  ['#/conta', 'Conta'],
];

/** @returns {Promise<Filho[]>} */
async function telaInstrutores() {
  /** @type {{ instrutores: InstrutorDaLista[] }} */
  const { instrutores } = await api.chamar('GET', '/instrutores');

  return [
    el('h1', {}, 'Administração'),
    el('h2', {}, 'Cadastrar instrutor'),
    el(
      'p',
      { class: 'suave' },
      'Crie a conta de acesso do instrutor. A senha pode ser trocada por ele na tela "Conta".',
    ),
    formulario(
      [
        { nome: 'email', rotulo: 'E-mail', tipo: 'email', autocomplete: 'email' },
        {
          nome: 'senha',
          rotulo: 'Senha inicial (mínimo de 8 caracteres)',
          tipo: 'password',
          autocomplete: 'new-password',
          minimo: 8,
        },
      ],
      'Cadastrar instrutor',
      async ({ email, senha }) => {
        /** @type {{ email: string }} */
        const criado = await api.chamar('POST', '/instrutores', { email, senha });
        estado.aviso = `Instrutor cadastrado: ${criado.email}.`;
        recarregar();
      },
    ),
    el('h2', {}, 'Instrutores cadastrados'),
    instrutores.length === 0
      ? el('p', { class: 'suave' }, 'Nenhum instrutor cadastrado ainda.')
      : el(
          'ul',
          { class: 'lista' },
          instrutores.map((instrutor) => el('li', {}, el('span', {}, instrutor.email))),
        ),
    navegacao(ITENS, '#/admin'),
  ];
}

/** @type {Record<string, () => Promise<Filho[]>>} */
export const telasDoAdmin = {
  '#/admin': telaInstrutores,
  '#/conta': () => telaConta({ papel: 'admin', itensDeNavegacao: ITENS }),
};
