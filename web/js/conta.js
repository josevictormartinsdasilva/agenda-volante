// Tela "Conta", comum a aluno e instrutor: trocar senha e sair; o aluno também exclui a conta.

import { ErroDaApi } from './api.js';
import { api, el, estado, formulario, irPara, mensagemDe, navegacao, recarregar } from './ui.js';

/**
 * @param {{ papel: 'admin' | 'aluno' | 'instrutor', itensDeNavegacao: Array<[string, string]> }} opcoes
 * @returns {Promise<import('./ui.js').Filho[]>}
 */
export async function telaConta({ papel, itensDeNavegacao }) {
  /** @type {{ conta: { email: string, nome: string | null } }} */
  const { conta } = await api.chamar('GET', '/conta/dados');
  const erroExportacao = el('p', { class: 'erro', role: 'alert' });
  const erroSaida = el('p', { class: 'erro', role: 'alert' });

  async function baixarDados() {
    erroExportacao.textContent = '';
    try {
      const dados = await api.chamar('GET', '/conta/dados');
      const arquivo = new Blob([JSON.stringify(dados, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(arquivo);
      const link = /** @type {HTMLAnchorElement} */ (
        el('a', { href: url, download: 'meus-dados-agenda-volante.json' })
      );
      link.click();
      URL.revokeObjectURL(url);
    } catch (falha) {
      if (falha instanceof ErroDaApi && falha.status === 401) {
        irPara('#/entrar');
        return;
      }
      erroExportacao.textContent = mensagemDe(falha);
    }
  }

  async function sair() {
    erroSaida.textContent = '';
    try {
      await api.chamar('DELETE', '/sessoes/atual');
      irPara('#/entrar');
    } catch (falha) {
      if (falha instanceof ErroDaApi && falha.status === 401) {
        irPara('#/entrar');
        return;
      }
      erroSaida.textContent = mensagemDe(falha);
    }
  }

  const camposDeDados =
    papel === 'aluno'
      ? [
          { nome: 'nome', rotulo: 'Nome', autocomplete: 'name', valor: conta.nome ?? '' },
          { nome: 'email', rotulo: 'E-mail', tipo: 'email', autocomplete: 'email', valor: conta.email },
          {
            nome: 'senhaAtual',
            rotulo: 'Senha atual (só se alterar o e-mail)',
            tipo: 'password',
            autocomplete: 'current-password',
            opcional: true,
          },
        ]
      : [
          { nome: 'email', rotulo: 'E-mail', tipo: 'email', autocomplete: 'email', valor: conta.email },
          { nome: 'senhaAtual', rotulo: 'Senha atual', tipo: 'password', autocomplete: 'current-password' },
        ];

  return [
    el('h1', {}, 'Conta'),
    el('h2', {}, 'Meus dados'),
    formulario(camposDeDados, 'Salvar dados', async ({ nome, email, senhaAtual }) => {
      /** @type {{ nome?: string, email?: string, senhaAtual?: string }} */
      const pedido = {};
      if (papel === 'aluno') pedido.nome = nome;
      if (email) pedido.email = email;
      if (senhaAtual) pedido.senhaAtual = senhaAtual;
      await api.chamar('PATCH', '/conta', pedido);
      estado.aviso = 'Dados da conta atualizados.';
      recarregar();
    }),
    el('h2', {}, 'Meus dados pessoais (LGPD)'),
    el('p', { class: 'suave' }, 'Baixe uma cópia em JSON dos seus dados cadastrais, aulas e extrato.'),
    erroExportacao,
    el(
      'button',
      { type: 'button', class: 'secundario', onclick: () => void baixarDados() },
      'Baixar meus dados (JSON)',
    ),
    el('h2', {}, 'Trocar senha'),
    formulario(
      [
        { nome: 'senhaAtual', rotulo: 'Senha atual', tipo: 'password', autocomplete: 'current-password' },
        { nome: 'novaSenha', rotulo: 'Senha nova (mínimo de 8 caracteres)', tipo: 'password', autocomplete: 'new-password', minimo: 8 },
      ],
      'Trocar senha',
      async ({ senhaAtual, novaSenha }) => {
        await api.chamar('POST', '/conta/senha', { senhaAtual, novaSenha });
        estado.aviso = 'Senha trocada. As outras sessões foram encerradas.';
        recarregar();
      },
    ),
    el('h2', {}, 'Sessão'),
    erroSaida,
    el('button', { type: 'button', class: 'secundario', onclick: () => void sair() }, 'Sair'),
    papel === 'aluno' &&
      el(
        'details',
        {},
        el('summary', {}, 'Excluir minha conta'),
        el(
          'p',
          { class: 'suave' },
          'Seu e-mail, sua senha e seu nome são apagados, e as aulas marcadas são canceladas. ' +
            'Os créditos que sobrarem no pacote não voltam pelo sistema: combine com o instrutor.',
        ),
        formulario(
          [{ nome: 'senha', rotulo: 'Confirme com a sua senha', tipo: 'password', autocomplete: 'current-password' }],
          'Excluir conta',
          async ({ senha }) => {
            if (!window.confirm('Excluir a sua conta? Isso não tem volta.')) return;
            await api.chamar('DELETE', '/conta', { senha });
            estado.aviso = 'Conta excluída.';
            irPara('#/entrar');
          },
          { perigo: true },
        ),
      ),
    navegacao(itensDeNavegacao, '#/conta'),
  ];
}
