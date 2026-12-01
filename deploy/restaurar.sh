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

# --clean --if-exists apaga cada tabela antes de recriá-la; --single-transaction faz tudo
# ou nada: se algo falhar no meio, o banco fica como estava. As migrations da cópia vêm
# junto, e a API aplica ao subir as que forem mais novas que ela.
# Aspas simples: o $PGDATABASE é o do contêiner, não o deste shell. Sem --dbname, o
# pg_restore só imprimiria o SQL em vez de restaurar.
# shellcheck disable=SC2016
if ! docker compose exec -T backup sh -c \
  'pg_restore --clean --if-exists --single-transaction --no-owner --dbname="$PGDATABASE"' \
  < "$arquivo"; then
  echo "A restauração falhou e foi desfeita; o banco continua como antes." >&2
  docker compose up -d --wait api
  exit 1
fi

docker compose up -d --wait api
echo "Banco restaurado de $arquivo e API no ar."
