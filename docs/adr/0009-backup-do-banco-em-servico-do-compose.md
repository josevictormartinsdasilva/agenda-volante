# 0009. Backup do banco num serviço do Compose de produção

- Status: aceito
- Data: 2026-12-01

## Contexto e problema

Com o deploy da etapa 6a, a agenda e o saldo dos alunos passam a existir num lugar só: o
volume do Postgres na VPS. Um disco que falha, uma migration errada ou um comando
descuidado apagariam aulas marcadas e créditos pagos, e o instrutor não teria como
reconstruir. O ADR 0008 deixou o sistema sem alunos reais até existir backup (etapa 6b).

## Fatores de decisão

- Primeiro não perder dado: a cópia precisa acontecer sem ninguém lembrar.
- Falha visível: um backup que para de funcionar em silêncio é pior que nenhum, porque dá
  falsa segurança.
- Restauração testada: cópia que nunca foi restaurada não se sabe se serve.
- Poucas peças e nada de credencial nova (um mantenedor só, ADR 0008).
- Dado pessoal nas cópias: retenção definida (LGPD) e arquivos protegidos.

## Alternativas consideradas

**Onde roda a cópia**

1. **Serviço `backup` no `docker-compose.prod.yml`** (escolhido), com a mesma imagem do
   Postgres e um script de shell num laço de 24 horas. Sobe e reinicia junto com o resto,
   é versionado no repositório e o job `producao` da CI o exercita de verdade. O
   `pg_dump` tem sempre a versão do servidor.
2. **`cron` do sistema na VPS chamando `docker compose exec db pg_dump`.** É o caminho
   clássico, mas fica fora do repositório (um passo a mais no roteiro, fácil de esquecer
   numa VPS nova) e a CI não consegue testá-lo.
3. **Imagem pronta de terceiros** (como `postgres-backup-local`). Agendamento e retenção
   prontos, mas mais uma imagem de fora com a senha do banco nas mãos, e a lógica deixa
   de estar no código que o autor precisa saber explicar.
4. **Backup do provedor da VPS (snapshot do disco).** Útil como camada extra, mas copia o
   disco com o Postgres rodando (cópia possivelmente inconsistente), depende do provedor
   e não se testa na CI.

**Quando copiar**

1. **Ao subir e depois a cada 24 horas** (escolhido). O `pg_dump` lê uma fotografia
   consistente sem travar a API (MVCC), e o banco de um instrutor tem poucos MB: a hora do
   dia não importa. Evita depender de fuso e de `cron` dentro do contêiner.
2. **Num horário fixo (3h da manhã).** Mais previsível, mas exige `cron` ou cálculo de
   horário no contêiner para um ganho que este volume de dados não justifica.

**Formato**

1. **`pg_dump --format=custom`** (escolhido): comprimido, e o `pg_restore` restaura com
   `--clean --single-transaction`.
2. **SQL puro.** Legível, mas maior, e a restauração com `psql` não desfaz sozinha uma
   falha no meio.

## Decisão

- Serviço `backup` (imagem `postgres:17-alpine`, sem portas) com `deploy/backup.sh`:
  grava em `.parcial`, confere com `pg_restore --list` e só então renomeia para
  `agenda-<data UTC>.dump`. Uma cópia interrompida nunca fica com cara de cópia boa.
- Volume próprio `backups`, arquivos com `umask 077`.
- Retenção de `BACKUP_RETENCAO_DIAS` (padrão 14), aplicada só depois de uma cópia nova dar
  certo: nunca se fica sem nenhuma.
- Falha não derruba o serviço: ele tenta de novo em 1 hora, e o `healthcheck` fica
  `unhealthy` quando a cópia mais nova passa de 26 horas, o que aparece no
  `docker compose ps`.
- `deploy/restaurar.sh`: pede que se digite `RESTAURAR`, confere o arquivo, faz uma cópia
  do estado atual, para a API, restaura com `--clean --if-exists --single-transaction` e
  sobe a API esperando o `healthcheck`.

## Como é verificado

- `tests/deploy/compose-producao.test.ts` prende: mesma imagem do banco, sem portas,
  senha obrigatória, volume próprio, retenção configurável, `healthcheck` de 26 horas,
  gravação em `.parcial` com conferência, `umask 077`, e no `restaurar.sh` a confirmação,
  a cópia prévia, a API parada e a transação única.
- O job `producao` da CI sobe a stack e espera o `backup` ficar `healthy` (só acontece
  com uma cópia no volume); confere a permissão `600`; cria uma conta, copia, cria outra,
  restaura e verifica que só a primeira existe e que ela entra pela API; confere que sem
  a confirmação nada é restaurado; e que o `docker stop` encerra o backup sem `SIGKILL`.

## Consequências

- As cópias ficam na própria VPS: protegem contra erro humano e migration ruim, não contra
  perder a VPS. Até escolher um storage externo, o roteiro pede trazer uma cópia para fora
  uma vez por semana, à mão.
- Até 24 horas de dados podem se perder (o intervalo entre cópias). Para um instrutor, as
  aulas de um dia se refazem conversando com os alunos; reduzir isso exigiria arquivar o
  WAL do Postgres, bem mais complexo.
- Uma conta excluída continua nas cópias por até 14 dias, e volta se uma cópia antiga for
  restaurada. Registrado em `docs/lgpd.md` e no roteiro de restauração.
- O healthcheck usa `start_interval`, que pede Docker Engine 25 ou mais novo.
