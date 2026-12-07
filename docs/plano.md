# Plano

Atualize o status ao concluir cada item.

## Fase 2: portfólio, rumo ao uso real (desde 16/11/2026)

Sem prazo fixo. A ordem é a prioridade: primeiro não corromper dado, depois operar com
segurança, depois o que o instrutor e o aluno enxergam. Uma etapa por vez.

| # | Entrega | Status |
|---|---|---|
| 1 | Saldo sob concorrência (R5 e R6): `creditar`/`debitar`/`cancelar` atômicos, `emTransacao`, `CHECK (saldo >= 0)`, testes de concorrência, ADR 0002 | feito em 16/11; contrato contra o Postgres e migration confirmados na CI |
| 2 | Robustez operacional: recusar a subida sem `DATABASE_URL` em produção; encerramento limpo no `SIGTERM`; readiness que consulta o banco e `healthcheck` no Compose | feito em 16/11; API `healthy` e `docker stop` sem `SIGKILL`, com o log "encerrando a aplicação", confirmados no job `producao` da CI |
| 3 | Contrato: schemas do `docs/openapi.yaml` validando corpos nas rotas do Fastify (ou nos testes) | feito em 16/11, nos testes: a entrada de cada rota é comparada com o contrato e as respostas do fluxo são validadas com Ajv. Achou e corrigiu uma divergência (`pattern` da `data`) |
| 4 | Autenticação: contas com e-mail e senha, login com sessão no banco, papéis admin, instrutor e aluno nas rotas, comando `admin:criar` para a primeira conta, ADR 0003 e `docs/lgpd.md` | feito em 16/11. Tabelas novas confirmadas na CI. **Falta rodar o k6 de novo** (o p95 medido é de antes do login) e **testar o `admin:criar` no contêiner** (com TTY, a senha não pode aparecer) |
| 4b | Endurecer o login: limite de tentativas, limpeza das sessões expiradas e proteção do `/metrics` | feito em 16/11 (ADR 0004): 5 tentativas por e-mail e 20 por IP a cada 15 min, limpeza de sessões a cada hora, `/metrics` na porta interna 9100. 9100 fechada fora do Compose confirmada no job `producao` da CI |
| 4c | Conta do aluno: trocar senha, recuperar senha, excluir conta e `GET /minhas-aulas` | feito em 16/11 (ADR 0005): recuperação por código que o instrutor gera e repassa; gancho pronto para a recuperação por e-mail (sem rota). Tabela `CodigoDeRedefinicao` e índice de `Aula.alunoId` confirmados na CI |
| 5 | Interface web do aluno (celular): ver horários livres, reservar e cancelar | feito em 17/11 (ADR 0006): HTML e JS sem build em `web/`, servidos pela API; criar conta, entrar, marcar, cancelar, minhas aulas, trocar senha, redefinir com código, sair e excluir conta; sessão em cookie `HttpOnly`. Fluxo conferido num Chrome sem janela (13 passos). **Falta conferir no Docker e num celular de verdade** |
| 5b | Interface do instrutor: publicar horários, agenda do dia, pacotes e código de redefinição | feito em 17/11: agenda do dia (marcar e cancelar por um aluno), publicar horários com repetição semanal, alunos com saldo, pacote e código (com link para o WhatsApp). API ganhou `GET /sessoes/atual` e o saldo em `GET /alunos`. Roteiro no Chrome com 17 passos (aluno e instrutor). **Falta conferir no Docker e num celular de verdade** |
| 5c | Retirar horário publicado (API e tela), tratando aula já reservada nele | feito em 17/11 (ADR 0007): `POST /disponibilidades/retirar`; com aula reservada, `409` até o instrutor confirmar, e aí a aula é cancelada e o crédito volta sem R6; a reserva trava o horário (`FOR SHARE`) e a retirada apaga antes de procurar a aula. Tela "Horários": tocar num horário publicado ou reservado retira. Roteiro no Chrome com 11 passos. Contrato "reserva e retirada simultâneas" confirmado na CI. **Falta conferir num celular de verdade** |
| 6a | Deploy numa VPS com HTTPS: `docker-compose.prod.yml` com Caddy, roteiro em `docs/deploy.md`, ADR 0008 | feito em 23/11: só 80 e 443 publicadas, cookie seguro e `TRUST_PROXY` ligados, senha do banco e domínio obrigatórios, HSTS, restart e log limitado; teste que lê o Compose e o Caddyfile, e job `producao` na CI que sobe a stack com `DOMINIO=localhost` (confere também a 9100 fechada e o encerramento sem `SIGKILL`, pendentes das etapas 2 e 4b). Job `producao` verde na CI (PR #11, 24/11). **Falta fazer o deploy na VPS** (contratar, DNS, certificado real do Let's Encrypt) |
| 6b | Backup do banco: cópia diária com retenção, restauração documentada e testada na CI | feito em 01/12 (ADR 0009): serviço `backup` no Compose de produção (imagem do Postgres, cópia ao subir e a cada 24 h, conferida antes de aceitar, 14 dias de retenção, `unhealthy` com cópia de mais de 26 h); `deploy/restaurar.sh` com confirmação, cópia prévia e recriação limpa do schema `public` numa transação única; job `producao` verde na CI (04/12, incluindo tabela de migration futura removida na restauração). Cópia para fora da VPS segue manual (semanal) |
| 7 | Atualizar Prisma 7 e Vitest 5 (`npm audit`) | feito em 04/12: Prisma 7.10.1 (`prisma.config.ts`, generator `prisma-client` em `src/infra/prisma/generated`, `@prisma/adapter-pg`), Vitest 5.1.2 e `@vitest/coverage-v8` 5.1.2; `npm audit` caiu de 18 vulnerabilidades (3 críticas) para 3 altas (apenas `effect` no `@prisma/config`, sem correção upstream no Prisma 7). Contrato contra o Postgres 17 com `@prisma/adapter-pg` e build/subida Docker no job `producao` confirmados verdes na CI (04/12) |
| 8 | Extrato de créditos: livro-razão imutável de compra, reserva, devolução, consumo e exclusão (`GET /meu-extrato`, `GET /alunos/:id/extrato`, interface web e ADR 0010) | feito em 07/12: tabela `MovimentacaoDeCredito` com `sequencia` para ordenação determinística e `CHECK (saldoApos >= 0)`, gravação na mesma `emTransacao` de `Pacote.saldo` mantendo `SUM(delta) === saldo`, rotas protegidas no OpenAPI e carregamento sob demanda nas telas do aluno e do instrutor. **Falta confirmar na CI** a migration e o contrato contra o Postgres 17 |
| 9 | Idempotência em `POST /aulas` (`Idempotency-Key`, ADR 0011): reenvios sequenciais ou simultâneos devolvem a reserva original sem debitar em dobro | feito em 07/12: tabela `ChaveDeIdempotencia` escopada por `(usuarioId, chave)` com TTL configurável (`IDEMPOTENCIA_DURACAO_HORAS`, padrão 24 h), `ON DELETE CASCADE` e limpeza horária; gravação na mesma `emTransacao` da reserva; `409` em reuso com pedido diferente e `400` em chave vazia; interface web envia e reaproveita a chave em erro de rede. **Falta confirmar na CI** a migration e o contrato contra o Postgres 17 |
| 10 | Direitos LGPD na API e interface: acesso, correção de nome/e-mail e portabilidade (`GET /conta/dados`, `PATCH /conta`, tela "Conta" e `docs/lgpd.md`) | feito em 07/12: `GET /conta/dados` exporta perfil, saldo, aulas e extrato em JSON sem hashes nem tokens; `PATCH /conta` altera nome (com trim) e e-mail (único via `trocarEmail`, exigindo `senhaAtual`, invalidando código pendente e derrubando outras sessões); sem migration nova; tela "Conta" ganhou edição de dados e botão "Baixar meus dados (JSON)". **Falta confirmar na CI** o contrato de `trocarEmail` contra o Postgres 17 |
| 11 | Tela do administrador (`GET /instrutores`, `web/js/admin.js`) e readiness `503` durante o encerramento (`SIGTERM`) | feito em 07/12: `GET /ready` passa a responder `503 { status: 'encerrando' }` assim que `SIGTERM`/`SIGINT` chega (mantendo `/health` em `200` durante a drenagem); `GET /instrutores` (`guarda('admin')`) no OpenAPI (23 operações); `web/js/admin.js` com cadastro/listagem de instrutores e reutilização de `telaConta` para o papel `admin` |

Depois, para comercializar (ordem a decidir): testes E2E no CI (Playwright), mais de um instrutor, cadastro ampliado com LGPD, lembretes. Detalhes em "Próximos passos" do README.

## Fase 1: trabalho do curso (Nível B), entregue em 13/11/2026

| Dia | Entrega | Status |
|---|---|---|
| 06/11 | Repositório, README com nível, Compose (API + Postgres), TS, ESLint, CI | feito |
| 07/11 | `src/domain/` com as regras R1–R6 e testes unitários; Strategy na política de cancelamento | feito |
| 08/11 | Prisma + Repository, endpoints do fluxo principal, teste de integração | feito |
| 09/11 | Métrica em `/metrics`, SLO declarado, gitleaks no CI | feito |
| 10/11 | `docs/openapi.yaml` + Spectral no CI, ADR 0001 | feito |
| 11/11 | Smoke k6 e `docs/desempenho.md` | feito. Medido em 13/11: p95 de 83,15 ms (`GET /horarios-livres`) e 137,88 ms (`POST /aulas`), 0% de falhas, SLO cumprido |
| 12/11 | README do primeiro dia, `docs/ia.md`, `CONTRIBUTORS.md`, clone limpo com Compose | feito |
| 13/11 | Envio no Moodle | entregue (informado pelo autor em 16/11; a CI verde no GitHub não foi conferida pela IA) |

## Fluxo principal (o que precisa funcionar de ponta a ponta)

1. Instrutor publica a disponibilidade (dias e horas cheias).
2. Aluno consulta os horários livres.
3. Aluno reserva um horário (valida R1–R5 e consome 1 crédito do pacote).
4. Instrutor consulta a agenda do dia.
5. Aluno cancela (R6: devolve o crédito só com 48 h ou mais de antecedência).

Apoio: cadastro de aluno e registro do pacote de aulas vendido.
