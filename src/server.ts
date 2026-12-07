import { randomUUID } from 'node:crypto';
import { PrismaPg } from '@prisma/adapter-pg';
import { Registry } from 'prom-client';
import { buildApp, buildAppDeMetricas } from './app.js';
import { criarAutenticacao } from './application/autenticacao.js';
import { criarCasosDeUso } from './application/casos-de-uso.js';
import { criarLimitesDeLogin } from './application/limite-de-tentativas.js';
import { carregarConfig } from './config.js';
import { encerrarAoReceberSinal } from './encerramento.js';
import { CancelamentoComAntecedencia } from './domain/politica-cancelamento.js';
import { criarRepositoriosEmMemoria } from './infra/memoria/repositorios-em-memoria.js';
import { PrismaClient } from './infra/prisma/generated/client.js';
import { criarRepositoriosPrisma } from './infra/prisma/repositorios-prisma.js';
import { conferirSenha, gerarHashDaSenha } from './seguranca/senha.js';
import { gerarCodigoCurto, gerarToken, resumirToken } from './seguranca/token.js';
import { repetirPeriodicamente } from './tarefas.js';

const UMA_HORA_MS = 3_600_000;

const config = carregarConfig();

// Composição: único lugar que escolhe as implementações concretas.
// Com DATABASE_URL a API usa o Postgres; sem ela, guarda tudo em memória (some ao reiniciar).
// Em produção, `carregarConfig` já recusou a subida sem DATABASE_URL.
const prisma = config.databaseUrl
  ? new PrismaClient({ adapter: new PrismaPg({ connectionString: config.databaseUrl }) })
  : undefined;
const repositorios = prisma ? criarRepositoriosPrisma(prisma) : criarRepositoriosEmMemoria();

const casos = criarCasosDeUso({
  repositorios,
  duracaoAulaMinutos: config.duracaoAulaMinutos,
  politica: new CancelamentoComAntecedencia(config.cancelamentoAntecedenciaHoras),
  idempotenciaDuracaoHoras: config.idempotenciaDuracaoHoras,
  agora: () => new Date(),
  gerarId: randomUUID,
});

const autenticacao = criarAutenticacao({
  repositorios,
  senhas: { gerarHash: gerarHashDaSenha, conferir: conferirSenha },
  tokens: { gerar: gerarToken, resumir: resumirToken, gerarCodigo: gerarCodigoCurto },
  sessaoDuracaoHoras: config.sessaoDuracaoHoras,
  codigoDuracaoMinutos: config.codigoRedefinicaoMinutos,
  limites: criarLimitesDeLogin(config.login, () => new Date()),
  agora: () => new Date(),
  gerarId: randomUUID,
});

// O `/ready` só responde 200 se o banco responder a uma consulta mínima e a API não estiver encerrando.
let encerrando = false;
const registroDeMetricas = new Registry();
const app = buildApp(config, casos, autenticacao, {
  registroDeMetricas,
  estaEncerrando: () => encerrando,
  verificarArmazenamento: async () => {
    if (prisma) await prisma.$queryRaw`SELECT 1`;
  },
});
const appDeMetricas = buildAppDeMetricas(registroDeMetricas, config);
app.log.info({ armazenamento: prisma ? 'postgres' : 'memoria' }, 'repositórios configurados');

// Sessão e código vencidos já são recusados no uso; esta limpeza só evita que as tabelas cresçam.
const pararLimpeza = repetirPeriodicamente(
  async () => {
    const sessoesRemovidas = await autenticacao.limparSessoesExpiradas();
    if (sessoesRemovidas > 0) {
      app.log.info({ removidas: sessoesRemovidas }, 'sessões expiradas removidas');
    }
    const codigosRemovidos = await autenticacao.limparCodigosExpirados();
    if (codigosRemovidos > 0) {
      app.log.info({ removidos: codigosRemovidos }, 'códigos de redefinição expirados removidos');
    }
    const chavesRemovidas = await casos.limparChavesDeIdempotenciaExpiradas();
    if (chavesRemovidas > 0) {
      app.log.info({ removidas: chavesRemovidas }, 'chaves de idempotência expiradas removidas');
    }
  },
  UMA_HORA_MS,
  (erro) => app.log.error({ err: erro }, 'falha na limpeza periódica'),
);

app.addHook('onClose', async () => {
  pararLimpeza();
  await appDeMetricas.close();
  await prisma?.$disconnect();
});

encerrarAoReceberSinal(app, process, () => {
  encerrando = true;
});

try {
  await app.listen({ port: config.port, host: config.host });
  await appDeMetricas.listen({ port: config.metricsPort, host: config.host });
} catch (erro) {
  app.log.error(erro);
  process.exit(1);
}
