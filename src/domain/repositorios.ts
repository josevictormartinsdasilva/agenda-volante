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
} from './tipos.js';

/**
 * Portas de persistência (Repository). O domínio e os casos de uso dependem só destas
 * interfaces; há duas implementações (em memória, em `src/infra/memoria/`, e com
 * Prisma, em `src/infra/prisma/`), trocáveis sem mexer nelas. Intervalos são
 * [de, ate), em UTC.
 */
export interface AlunoRepository {
  salvar(aluno: Aluno): Promise<void>;
  buscarPorId(id: string): Promise<Aluno | undefined>;
  /** Todos os alunos, em ordem de nome. */
  listar(): Promise<Aluno[]>;
}

export interface UsuarioRepository {
  /**
   * Insere a conta. Lança `EmailJaCadastrado` se o e-mail já tem conta: a unicidade vale
   * no armazenamento, então dois cadastros simultâneos com o mesmo e-mail não passam juntos.
   */
  criar(usuario: Usuario): Promise<void>;
  buscarPorEmail(email: string): Promise<Usuario | undefined>;
  buscarPorId(id: string): Promise<Usuario | undefined>;
  /** A conta de um aluno (cada aluno tem no máximo uma). */
  buscarPorAluno(alunoId: string): Promise<Usuario | undefined>;
  listarPorPapel(papel: Papel): Promise<Usuario[]>;
  trocarSenha(id: string, senhaHash: string): Promise<void>;
  /**
   * Atualiza o e-mail da conta. Lança `EmailJaCadastrado` se o novo e-mail já pertence a
   * outra conta (unicidade garantida pelo armazenamento).
   */
  trocarEmail(id: string, email: string): Promise<void>;
  remover(id: string): Promise<void>;
}

export interface CodigoDeRedefinicaoRepository {
  /** Grava o código da conta, substituindo o anterior: só o mais novo vale. */
  salvar(codigo: CodigoDeRedefinicao): Promise<void>;
  /** Consulta o código atual da conta, sem consumi-lo. */
  buscar(usuarioId: string): Promise<CodigoDeRedefinicao | undefined>;
  /**
   * Apaga o código se ele for o da conta e ainda valer em `agora`, numa operação só.
   * Devolve se apagou: de dois consumos simultâneos, só um recebe `true`.
   */
  consumir(usuarioId: string, codigoHash: string, agora: Date): Promise<boolean>;
  /** Idempotente. */
  remover(usuarioId: string): Promise<void>;
  /** Remove os códigos que expiram até `ate` (inclusive). Devolve quantos removeu. */
  removerExpirados(ate: Date): Promise<number>;
}

export interface SessaoRepository {
  salvar(sessao: Sessao): Promise<void>;
  buscar(tokenHash: string): Promise<Sessao | undefined>;
  /** Idempotente: remover uma sessão que não existe não é erro. */
  remover(tokenHash: string): Promise<void>;
  /** Remove as sessões que expiram até `ate` (inclusive). Devolve quantas removeu. */
  removerExpiradas(ate: Date): Promise<number>;
  /** Remove as sessões da conta, menos a de `excetoTokenHash`. Devolve quantas removeu. */
  removerDoUsuario(usuarioId: string, excetoTokenHash?: string): Promise<number>;
}

/**
 * O saldo só muda por operações atômicas (`creditar` e `debitar`). Não existe "gravar
 * o saldo que eu calculei": quem lê, calcula e grava perde a atualização de quem gravou
 * no meio do caminho (ADR 0002).
 */
export interface PacoteRepository {
  /** Soma `quantidade` ao saldo, criando o pacote se o aluno ainda não tem. */
  creditar(alunoId: string, quantidade: number): Promise<Pacote>;
  /**
   * Consome 1 crédito. Lança `SaldoInsuficiente` se não há pacote ou o saldo é zero (R5):
   * a checagem e o débito são uma operação só, então o saldo nunca fica negativo.
   */
  debitar(alunoId: string): Promise<Pacote>;
  buscarPorAluno(alunoId: string): Promise<Pacote | undefined>;
  /** Todos os pacotes (um por aluno que já recebeu crédito). */
  listar(): Promise<Pacote[]>;
  /** Remove o pacote do aluno (idempotente). */
  remover(alunoId: string): Promise<void>;
}

/**
 * Livro-razão imutável (append-only) do saldo do pacote (ADR 0010). Cada registro nasce
 * dentro da mesma transação que altera `Pacote.saldo`.
 */
export interface MovimentacaoRepository {
  registrar(movimentacao: MovimentacaoDeCredito): Promise<void>;
  /** Movimentações do aluno, da mais recente para a mais antiga (desempate por ordem de gravação). */
  listarDoAluno(alunoId: string): Promise<MovimentacaoDeCredito[]>;
}

/**
 * Chaves de idempotência de `POST /aulas` (ADR 0011). Escopadas por conta (`usuarioId`) e
 * com prazo de expiração.
 */
export interface IdempotenciaRepository {
  /** Busca o registro ainda válido (`expiraEm > agora`). */
  buscar(usuarioId: string, chave: string, agora: Date): Promise<RegistroDeIdempotencia | undefined>;
  /**
   * Grava o registro (substituindo eventual registro já expirado com a mesma chave).
   * Lança `ConflitoDeIdempotencia` se já existe registro válido para `(usuarioId, chave)`.
   */
  salvar(registro: RegistroDeIdempotencia, agora: Date): Promise<void>;
  /** Remove todas as chaves da conta (usado na exclusão de conta). */
  removerDoUsuario(usuarioId: string): Promise<void>;
  /** Remove registros com `expiraEm <= ate`. Devolve quantos removeu. */
  removerExpiradas(ate: Date): Promise<number>;
}

export interface DisponibilidadeRepository {
  /** Idempotente: publicar um horário que já existe não o duplica. */
  publicar(inicios: readonly Date[]): Promise<void>;
  listarEntre(de: Date, ate: Date): Promise<Date[]>;
  /** Apaga o horário e devolve `true`; devolve `false` se ele não estava publicado. */
  retirar(inicio: Date): Promise<boolean>;
  /**
   * Diz se o horário está publicado e, dentro de `emTransacao`, impede que ele seja retirado
   * até a transação terminar (R4 sob concorrência, ADR 0007). Uma retirada que já apagou o
   * horário, mas ainda não terminou, faz esta chamada esperar e devolver `false`.
   */
  travar(inicio: Date): Promise<boolean>;
}

export interface AulaRepository {
  /**
   * Insere ou atualiza pelo `id`. Lança `HorarioOcupado` se outra aula reservada já
   * começa no mesmo instante (R3): a restrição vale no armazenamento, não só na checagem.
   */
  salvar(aula: Aula): Promise<void>;
  /**
   * Passa a aula de reservada para cancelada e devolve `true`. Devolve `false`, sem
   * alterar nada, se não há aula reservada com esse `id` (já cancelada ou inexistente):
   * de dois cancelamentos simultâneos, só um recebe `true`.
   */
  cancelar(id: string): Promise<boolean>;
  buscarPorId(id: string): Promise<Aula | undefined>;
  /** Todas as aulas (reservadas e canceladas) que começam no intervalo. */
  listarEntre(de: Date, ate: Date): Promise<Aula[]>;
  /** Todas as aulas do aluno, de qualquer status, em ordem de início. */
  listarDoAluno(alunoId: string): Promise<Aula[]>;
}

export interface Repositorios {
  alunos: AlunoRepository;
  usuarios: UsuarioRepository;
  sessoes: SessaoRepository;
  codigos: CodigoDeRedefinicaoRepository;
  pacotes: PacoteRepository;
  movimentacoes: MovimentacaoRepository;
  idempotencia: IdempotenciaRepository;
  disponibilidade: DisponibilidadeRepository;
  aulas: AulaRepository;
}

/**
 * Repositórios mais a transação (unidade de trabalho). Tudo o que `trabalho` gravar pelos
 * repositórios que recebe vale junto ou não vale: se ele lançar, nada fica gravado.
 */
export interface Armazenamento extends Repositorios {
  emTransacao<T>(trabalho: (repos: Repositorios) => Promise<T>): Promise<T>;
}
