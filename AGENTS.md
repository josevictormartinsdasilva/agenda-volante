---
description: Convenções, arquitetura e regras de trabalho do projeto Agenda Volante.
---

# Agenda Volante — regras do projeto

## O que é este projeto

API e interface web de agendamento de aulas para instrutor de trânsito autônomo (resolução do Contran de dez/2025). O cliente é real: o aluno consulta horários livres e reserva pelo celular sem interromper o instrutor.

- Regras de negócio e escopo: `docs/regras-de-negocio.md`
- Plano e status: `docs/plano.md`
- Contrato HTTP: `docs/openapi.yaml`
- Referência histórica: `CLAUDE.md`

## Fase atual

- **Fase 1 (encerrada em 13/11/2026):** trabalho final Full Cycle Nível B. Não regredir: `docker compose up --build` em um comando, CI verde, coverage mínimo, segredos fora do repo e números de desempenho só com medição real.
- **Fase 2 (portfólio, rumo ao uso real):** etapas 1 a 7 concluídas. Prioridade: integridade de dados → segurança/LGPD → funcionalidade.

## Stack

Node.js 22+, TypeScript (strict, ESM/NodeNext), Fastify 5 (pino), Vitest 5 + `@vitest/coverage-v8`, ESLint 9 (flat config), PostgreSQL 17 via Docker Compose, Prisma 7 (`prisma.config.ts`, generator `prisma-client` em `src/infra/prisma/generated`, `@prisma/adapter-pg`), `prom-client`, Spectral, k6.

## Comandos de verificação

```bash
npm run lint          # ESLint
npm run lint:api      # Spectral em docs/openapi.yaml
npm run typecheck     # tsc --noEmit (inclui web/js via checkJs)
npm run test:coverage # Vitest + coverage mínimo (o CI usa este)
npm run build         # compila para dist/
```

Antes de encerrar qualquer tarefa de código, rode todos os comandos acima — tudo verde.

## Arquitetura

- `src/domain/`: regras de negócio puras (R1–R6). **Sem** Fastify, Prisma ou I/O.
- `src/app.ts` monta a aplicação; `src/server.ts` só escuta as portas. Testes HTTP usam `app.inject()`.
- `src/config.ts`: toda configuração vem do ambiente (fail-fast na subida).
- Dependências apontam para dentro: rotas → casos de uso → domínio (inversão via interfaces em `src/domain/repositorios.ts`).
- Duas implementações dos repositórios (`src/infra/memoria/` e `src/infra/prisma/`) presas ao contrato compartilhado (`tests/infra/contrato-de-repositorios.ts`). Mudou a interface, mudam as duas e o contrato.
- Autenticação (ADR 0003–0005): papéis `admin`, `instrutor` e `aluno`; rota declara `guarda(...)`, posse fica no caso de uso. Rota nova nasce protegida e o OpenAPI declara `security`. Segredos de uso único (token de sessão, código de redefinição) são guardados apenas como SHA-256 e consumidos atomicamente.
- Nenhuma credencial de conta em `.env`, Compose ou imagem: o admin nasce de `npm run admin:criar`.
- `/metrics` fica na porta interna `METRICS_PORT` (9100), nunca publicada (ADR 0004).
- Concorrência (ADR 0002 e 0007): nunca "ler, calcular e gravar" valor disputado; condição vai no comando de gravação e operações acopladas vão em `emTransacao`.
- `web/`: HTML/JS sem build (ADR 0006), checado por `tsc` via JSDoc. Dados de API/usuário entram sempre como texto (`textContent`/`append`), nunca HTML; sem script inline (CSP restrita); sessão só no cookie `HttpOnly` + `SameSite=Strict` (nunca `localStorage`).

## Convenções e regras de trabalho

- Código, nomes de domínio, mensagens de erro, commits e docs em **português** (termos técnicos consagrados podem ficar em inglês).
- **Não faça commit nem push sem autorização.** Proponha mensagens pequenas em Conventional Commits (português).
- Regra de negócio ou correção nova: escreva os testes antes (com asserções reais), atualize `docs/openapi.yaml` quando houver novo status/schema e valide com `tests/integracao/contrato-openapi.test.ts`.
- Datas: armazene em UTC; grade de horários no fuso `America/Fortaleza`.
- Decisões de design: explique em 2–3 frases o porquê e a alternativa descartada; decisões relevantes viram ADR em `docs/adr/`.
- Ao fim de cada tarefa significativa, adicione uma linha em `docs/ia.md` e atualize `docs/plano.md`.
- **Não amplie o escopo por conta própria.** Siga a ordem de `docs/plano.md`.
- Dado pessoal novo só entra após tratar a LGPD (`docs/lgpd.md`).
- Nunca leia, crie com valores reais ou commite `.env`; novas variáveis vão para `.env.example` com valor fictício.
- Se não houver Docker/Postgres no ambiente de execução, informe explicitamente que o contrato contra Postgres e o Compose só serão confirmados na CI ou na máquina do autor.
