# Roteiro de pendências — próxima branch (testes em casa e próximos passos)

Atualizado em **04/12/2026**.

## O que já está concluído

- **Fase 1 (trabalho do curso):** entregue em 13/11/2026.
- **Fase 2 — Etapas 1 a 7 (`docs/plano.md`):** todas implementadas e confirmadas verdes na CI:
  - `feature/backup-banco` — backup diário + restauração (etapa 6b).
  - `fix/auditoria-e-endurecimento` — Blocos 1, 2 e 3 da auditoria (domínio, segurança, integridade, interface web, limites/cabeçalhos, `restaurar.sh` com recriação limpa do schema `public` e `backup.sh`).
  - `chore/prisma-7-vitest-5` — Etapa 7 (Prisma 7.10.1 com `prisma.config.ts` e `@prisma/adapter-pg`, Vitest 5.1.2, `npm audit` de 18 para 3 altas apenas em `effect` no `@prisma/config`).
  - `chore/antigravity-e-validacoes` — Bloco 5 (`AGENTS.md` + `.agents/skills/{verificar,proximo-dia,explicar}`).

---

## O que fazer na próxima branch (máquina de casa, com Docker Desktop)

Sugestão de nome de branch (a partir de `develop` depois de mergear os PRs abertos):

```powershell
git checkout develop
git pull
git checkout -b docs/validacoes-docker-e-k6
```

### 1. Subir a stack local no Docker
- [ ] Rodar `docker compose up --build -d`
- [ ] Confirmar que `db` e `api` ficam `healthy` (`docker compose ps`)

### 2. Validar `admin:criar` com TTY real (pendência da etapa 4)
- [ ] Rodar `docker compose exec api npm run admin:criar`
- [ ] Confirmar que a senha **não aparece** no terminal enquanto digita
- [ ] Criar um admin de teste local (ex.: `admin@exemplo.com`)

### 3. Rodar o smoke test k6 pós-autenticação (pendência da etapa 4)
- [ ] Executar no PowerShell com as credenciais criadas no passo 2:
  ```powershell
  $env:ADMIN_EMAIL = 'admin@exemplo.com'
  $env:ADMIN_SENHA = 'SUA_SENHA_DE_TESTE'
  npm run smoke
  ```
- [ ] Confirmar que os thresholds passam (`p95 < 300 ms` nos dois endpoints e falhas `< 1%`)
- [ ] Copiar os números **reais** da saída para `docs/desempenho.md` e `README.md`:
  - data da medição, máquina (CPU/RAM/SO), versão do Docker e do k6;
  - `p95` de `GET /horarios-livres`, `p95` de `POST /aulas`, `p95` geral;
  - taxa de falhas (`http_req_failed`), checks e duração total.

### 4. Validar a interface web no Docker e num celular real (pendência das etapas 5, 5b e 5c)
- [ ] Fazer login como admin (`POST /sessoes`) e criar um instrutor (`POST /instrutores`)
- [ ] Abrir `http://localhost:3000` no navegador e `http://<IP-DO-PC>:3000` num celular na mesma rede Wi-Fi
- [ ] Conferir ponta a ponta:
  - [ ] Aluno: criar conta em `"Ainda não tenho conta"`, entrar, tentar marcar sem saldo, trocar senha, sair
  - [ ] Instrutor: entrar, publicar horários (inclusive repetição semanal), registrar pacote para o aluno
  - [ ] Aluno: marcar aula, ver em `"Início"`, cancelar (confirmando aviso de R6)
  - [ ] Instrutor: marcar aula para o aluno na Agenda (confirmando o `window.confirm`), verificar que aula passada não mostra `"Cancelar"`, retirar horário livre e retirar horário com aula reservada (confirmando devolução de crédito)
  - [ ] Recuperação e exclusão: instrutor gera código de redefinição → aluno redefine senha em `"Esqueci a senha"` → aluno exclui a própria conta e some de `GET /alunos`
- [ ] Ao terminar, derrubar os contêineres e volumes de teste:
  ```powershell
  docker compose down -v
  ```

### 5. Atualizar documentação e encerrar a branch
- [ ] Atualizar `docs/desempenho.md` e `README.md` com os números reais do k6
- [ ] Atualizar `docs/plano.md` removendo os avisos `"Falta conferir..."` das etapas 4, 5, 5b e 5c
- [ ] Registrar a tarefa em `docs/ia.md` (se usada com agente)
- [ ] Rodar `npm run lint`, `npm run lint:api`, `npm run typecheck`, `npm run test:coverage` e `npm run build`
- [ ] Commitar (ex.: `docs: registra medição k6 pós-login e validações manuais no Docker`) e abrir PR para `develop`

---

## Próxima etapa depois das validações (outra branch / operação)

### Produção (antes de alunos reais)
- [ ] Contratar VPS, configurar DNS e subir `docker-compose.prod.yml` com Let's Encrypt seguindo `docs/deploy.md`
- [ ] Validar `docs/lgpd.md` (base legal, consentimento e retenção de backups) antes de cadastrar alunos reais

### Próximas evoluções de código (escolher 1 por branch — fila de `README.md`)
- [x] **Extrato de créditos:** histórico auditável de compra, reserva, devolução e consumo de aulas (etapa 8, ADR 0010)
- [x] **Idempotência em `POST /aulas`:** cabeçalho `Idempotency-Key` para reenvios em rede móvel instável (etapa 9, ADR 0011)
- [x] **Direitos LGPD na API:** alterar nome/e-mail e exportar os próprios dados (etapa 10, `GET /conta/dados`, `PATCH /conta`, `docs/lgpd.md`)
- [x] **Tela do administrador:** cadastro e listagem de instrutores pela interface web (`GET /instrutores`, `web/js/admin.js`, etapa 11)
- [ ] **Testes E2E no CI (Playwright):** automatizar o roteiro de aluno e instrutor no navegador
- [x] **Readiness `503` no `SIGTERM`:** tirar a instância do balanceador durante o encerramento (etapa 11)
- [ ] **Multi-instrutor:** `instrutorId` em `Disponibilidade` e `Aula`
