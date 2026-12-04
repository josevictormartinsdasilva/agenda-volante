#!/bin/sh
# Restaura o banco de produção a partir de uma cópia do backup (etapa 6b, ADR 0009).
# Roda na VPS, na pasta do projeto, com COMPOSE_FILE=docker-compose.prod.yml no .env:
#
#   sh deploy/restaurar.sh agenda-2026-12-01T030000Z.dump
#
# O arquivo é um caminho no servidor. Para usar uma cópia que está no volume, traga-a
# antes com `docker compose cp backup:/backups/<arquivo> .` (roteiro em docs/deploy.md).

set -eu

arquivo="${1:-}"
if [ -z "$arquivo" ] || [ ! -f "$arquivo" ]; then
  echo "uso: sh deploy/restaurar.sh <arquivo .dump>" >&2
  exit 2
fi

echo "Isto APAGA o banco atual e põe no lugar o conteúdo de $arquivo."
echo "A API fica fora do ar durante a restauração."
printf 'Para continuar, digite RESTAURAR: '
read -r resposta
if [ "$resposta" != "RESTAURAR" ]; then
  echo "Nada foi feito."
  exit 1
fi

# Primeiro confere o arquivo: um .dump corrompido pararia aqui, antes de mexer em nada.
docker compose exec -T backup pg_restore --list < "$arquivo" > /dev/null

# Uma cópia do estado atual, para desfazer se o arquivo escolhido for o errado.
docker compose exec -T backup sh /usr/local/bin/backup.sh agora

# Sem a API, ninguém grava no meio da restauração.
docker compose stop api

# Recria o schema public limpo e restaura o dump numa transação única:
# - apaga inclusive tabelas/enums de migrations mais novas que não existem no .dump
#   (pg_restore --clean só apagaria os objetos presentes na cópia);
# - com --single-transaction e ON_ERROR_STOP=1, qualquer falha desfaz tudo,
#   inclusive o DROP SCHEMA, deixando o banco como estava.
# As migrations da cópia vêm junto, e a API aplica ao subir as que forem mais novas.
# Aspas simples: o $PGDATABASE é o do contêiner, não o deste shell.
# shellcheck disable=SC2016
if ! docker compose exec -T backup sh -eu -c '
  umask 077
  tmp=$(mktemp)
  trap '\''rm -f "$tmp"'\'' EXIT
  printf '\''DROP SCHEMA public CASCADE;\nCREATE SCHEMA public;\n'\'' > "$tmp"
  pg_restore --no-owner --no-privileges -f - >> "$tmp"
  psql --single-transaction -v ON_ERROR_STOP=1 --dbname="$PGDATABASE" -f "$tmp"
' < "$arquivo"; then
  echo "A restauração falhou e foi desfeita; o banco continua como antes." >&2
  docker compose up -d --wait api
  exit 1
fi

docker compose up -d --wait api
echo "Banco restaurado de $arquivo e API no ar."
