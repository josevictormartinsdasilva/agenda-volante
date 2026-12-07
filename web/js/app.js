// Interface web: uma página só, com as telas trocadas pelo endereço (#/entrar, #/inicio,
// #/agenda...). Sem framework e sem etapa de build (ADR 0006).
//
// Este arquivo só decide qual tela mostrar: as telas ficam em publicas.js (sem login),
// aluno.js e instrutor.js; as peças comuns, em ui.js.

import { telasDoAdmin } from './admin.js';
import { ErroDaApi } from './api.js';
import { telasDoAluno } from './aluno.js';
import { telasDoInstrutor } from './instrutor.js';
import { INICIO_POR_PAPEL, telaCriarConta, telaEntrar, telaEsqueci } from './publicas.js';
import { api, el, estado, irPara, mensagemDe } from './ui.js';

/** @typedef {import('./ui.js').Filho} Filho */
/** @typedef {{ papel: 'admin' | 'instrutor' | 'aluno', alunoId: string | null }} Sessao */

const raiz = /** @type {HTMLElement} */ (document.getElementById('app'));

/** @type {Record<string, () => Promise<Filho[]>>} */
const telasPublicas = {
  '#/entrar': telaEntrar,
  '#/criar-conta': telaCriarConta,
  '#/esqueci': telaEsqueci,
};

/** @type {Record<string, Record<string, () => Promise<Filho[]>>>} */
const telasPorPapel = { admin: telasDoAdmin, aluno: telasDoAluno, instrutor: telasDoInstrutor };

/** Contador sequencial para ignorar respostas de navegações antigas (corrida). */
let navegacaoAtual = 0;

/** As telas de quem está logado, conforme o papel. Sem sessão: lança 401. */
async function telasDaSessao() {
  /** @type {Sessao} */
  const sessao = await api.chamar('GET', '/sessoes/atual');
  const telas = telasPorPapel[sessao.papel] ?? {};
  return { telas, inicio: INICIO_POR_PAPEL[sessao.papel] };
}

async function mostrar() {
  const id = ++navegacaoAtual;
  const aviso = estado.aviso;
  estado.aviso = '';
  try {
    let tela = telasPublicas[location.hash];
    if (!tela) {
      const { telas, inicio } = await telasDaSessao();
      if (id !== navegacaoAtual) return;
      tela = telas[location.hash];
      if (!tela) {
        // Endereço vazio ou de outro papel: vai para o início de quem está logado.
        estado.aviso = aviso;
        irPara(inicio);
        return;
      }
    }
    const conteudo = await tela();
    if (id !== navegacaoAtual) return;
    raiz.replaceChildren(
      ...[aviso && el('p', { class: 'aviso', role: 'status' }, aviso), ...conteudo].filter(
        (filho) => filho !== null && filho !== undefined && filho !== false,
      ),
    );
    window.scrollTo(0, 0);
  } catch (falha) {
    if (id !== navegacaoAtual) return;
    if (falha instanceof ErroDaApi && falha.status === 401) {
      estado.aviso = aviso;
      irPara('#/entrar');
      return;
    }
    raiz.replaceChildren(el('p', { class: 'erro' }, mensagemDe(falha)));
  }
}

window.addEventListener('hashchange', () => void mostrar());
window.addEventListener('agenda:recarregar', () => void mostrar());
void mostrar();
