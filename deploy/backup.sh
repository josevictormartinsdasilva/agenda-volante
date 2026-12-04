#!/bin/sh
# Backup do banco de produção (etapa 6b, ADR 0009). Roda no serviço "backup" do
# docker-compose.prod.yml, com a mesma imagem do Postgres: o pg_dump tem a versão do
# servidor. A conexão vem das variáveis PGHOST, PGUSER, PGPASSWORD e PGDATABASE.
#
#   backup.sh         faz uma cópia agora e depois uma a cada 24 horas (o serviço)
#   backup.sh agora   faz uma cópia e sai (cópia manual, ou antes de restaurar)
#
# As cópias ficam no volume "backups", com nome em UTC: agenda-2026-12-01T0300Z.dump.

set -u

# Os arquivos têm dados pessoais dos alunos: só o dono lê.
umask 077

RETENCAO_DIAS="${BACKUP_RETENCAO_DIAS:-14}"
case "$RETENCAO_DIAS" in
  ''|*[!0-9]*)
    echo "backup: BACKUP_RETENCAO_DIAS inválida: $RETENCAO_DIAS (use um inteiro >= 1)" >&2
    exit 1
    ;;
esac
if [ "$RETENCAO_DIAS" -lt 1 ]; then
  echo "backup: BACKUP_RETENCAO_DIAS inválida: $RETENCAO_DIAS (use um inteiro >= 1)" >&2
  exit 1
fi

copiar() {
  final="/backups/agenda-$(date -u +%Y-%m-%dT%H%M%SZ).dump"
  parcial="$final.parcial"

  # Grava com outro nome e só renomeia depois de conferir: uma cópia interrompida no meio
  # (disco cheio, banco caiu) nunca fica com cara de cópia boa.
  if pg_dump --format=custom --file="$parcial" \
    && pg_restore --list "$parcial" > /dev/null; then
    mv "$parcial" "$final"
    echo "backup: cópia gravada em $final ($(du -h "$final" | cut -f1))"
  else
    rm -f "$parcial"
    echo "backup: a cópia FALHOU; a anterior continua valendo" >&2
    return 1
  fi

  # Retenção: apaga as cópias com mais de RETENCAO_DIAS dias. Só roda depois de uma cópia
  # boa, para nunca ficar sem nenhuma.
  find /backups -name 'agenda-*.dump' -mtime "+$((RETENCAO_DIAS - 1))" -print -delete \
    | sed 's/^/backup: apagada pela retenção: /'
  # Restos de cópias interrompidas (contêiner parado no meio do pg_dump).
  find /backups -name '*.parcial' -mmin +60 -delete
}

if [ "${1:-}" = "agora" ]; then
  copiar
  exit $?
fi

echo "backup: uma cópia por dia, guardadas por $RETENCAO_DIAS dias"

# O shell é o processo 1 do contêiner e, sem isto, ignora o SIGTERM do `docker stop`
# (que então esperaria 10 s e mandaria SIGKILL). O `sleep` em segundo plano com `wait`
# deixa o sinal ser atendido na hora, em vez de só quando o sleep acabar.
trap 'echo "backup: encerrando"; exit 0' TERM INT

while true; do
  # Falha não derruba o serviço: o healthcheck fica "unhealthy" quando a cópia mais nova
  # passa de 26 horas, e a próxima tentativa vem em 1 hora em vez de 24.
  if copiar; then
    sleep 86400 &
  else
    sleep 3600 &
  fi
  wait $!
done
