# Deploy numa VPS

Roteiro para pôr o Agenda Volante no ar com HTTPS, num servidor só, com o
[`docker-compose.prod.yml`](../docker-compose.prod.yml). O porquê das escolhas está no
[ADR 0008](adr/0008-deploy-em-vps-com-compose-e-caddy.md).

```
internet ──80/443──▶ proxy (Caddy, HTTPS) ──3000──▶ api ──5432──▶ db
                                                     └── 9100 (/metrics, só rede interna)
                                                     backup ──5432──▶ db  (volume "backups")
```

Só o Caddy publica portas. API, banco, métricas e backup ficam na rede interna do Compose.

> **Backup:** o serviço `backup` copia o banco todo dia e guarda as cópias por 14 dias,
> **dentro da VPS**. Se a VPS se perder, as cópias vão junto: traga uma para fora de tempos
> em tempos, como em [Backup e restauração](#backup-e-restauração).

## 1. O que contratar

- **VPS** com Ubuntu 24.04 LTS, 1 vCPU e 1 a 2 GB de RAM. É suficiente para um
  instrutor: o smoke de 13/11 rodou com folga numa máquina comum
  ([`desempenho.md`](desempenho.md)).
- **Datacenter no Brasil.** Hospedar fora conta como transferência internacional de dados
  pessoais (LGPD, art. 33) e precisaria de justificativa própria ([`lgpd.md`](lgpd.md)).
- **Um domínio** (ou subdomínio) em que você consiga criar registro DNS.

## 2. Preparar o servidor

Como root, só desta vez:

```bash
adduser deploy && usermod -aG sudo deploy
# copie sua chave pública para /home/deploy/.ssh/authorized_keys e teste o login com ela
```

Depois, como `deploy`:

```bash
# SSH só por chave, sem login de root
sudo sed -i 's/^#\?PasswordAuthentication .*/PasswordAuthentication no/; s/^#\?PermitRootLogin .*/PermitRootLogin no/' /etc/ssh/sshd_config
sudo systemctl restart ssh

# Firewall: SSH, HTTP e HTTPS, nada mais
sudo ufw allow OpenSSH && sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw enable

# Atualizações de segurança automáticas
sudo apt update && sudo apt install -y unattended-upgrades && sudo dpkg-reconfigure -plow unattended-upgrades
```

Instale o Docker Engine com o Compose seguindo a documentação oficial
(<https://docs.docker.com/engine/install/ubuntu/>) e ponha o usuário no grupo:
`sudo usermod -aG docker deploy` (saia e entre de novo no SSH).

> **Atenção:** porta publicada pelo Docker **passa por fora do `ufw`**. Por isso o
> Compose de produção publica só a 80 e a 443, e o teste
> `tests/deploy/compose-producao.test.ts` impede que outra porta apareça ali.

## 3. Apontar o domínio

No painel do seu DNS, crie um registro **A** do domínio (por exemplo
`agenda.seudominio.com.br`) para o IP da VPS. Confira antes de seguir:

```bash
dig +short agenda.seudominio.com.br   # tem que devolver o IP da VPS
```

Sem isso, o Caddy não consegue o certificado: o Let's Encrypt valida pela porta 80.

## 4. Configurar

```bash
git clone https://github.com/<usuario>/agenda-volante.git
cd agenda-volante
cp .env.example .env
chmod 600 .env
```

Edite o `.env` e defina pelo menos:

| Variável | Valor |
|---|---|
| `DOMINIO` | o domínio do passo 3, sem `https://` |
| `POSTGRES_PASSWORD` | gere com `openssl rand -hex 32` (hexadecimal: `/`, `+` e `=` do base64 quebrariam a `DATABASE_URL`) |
| `COMPOSE_FILE` | `docker-compose.prod.yml`, para que todo `docker compose` neste servidor use o arquivo de produção sem precisar do `-f` (o `deploy/restaurar.sh` conta com isso) |

Os demais (regras de negócio, duração da sessão, `BACKUP_RETENCAO_DIAS`) têm padrão; veja
o `.env.example`.
Sem `DOMINIO` ou `POSTGRES_PASSWORD`, o Compose recusa subir e diz qual falta.

## 5. Subir

```bash
docker compose up -d --build
docker compose ps        # api e backup "healthy"; proxy e db "running"
curl https://agenda.seudominio.com.br/health
# {"status":"ok"}
```

Na primeira subida o Caddy leva alguns segundos para obter o certificado. Se o `curl`
falhar, veja `docker compose logs proxy`: o erro mais comum é DNS ainda não propagado ou
porta 80 fechada.

## 6. Primeira conta e instrutor

O administrador nasce de um comando que pede e-mail e senha no terminal (a senha não
aparece; o `exec` já dá ao comando um terminal de verdade, sem `-T`):

```bash
docker compose exec api npm run admin:criar
```

Depois, cadastre o instrutor pela API (a tela do administrador ainda não existe), como em
"Experimente o fluxo principal" no README, trocando `http://localhost:3000` pelo domínio.
O instrutor entra pelo navegador em `https://<DOMINIO>` e o aluno cria a conta por lá.

## Operação

```bash
docker compose logs -f api      # logs da API (JSON, um por requisição)
docker compose restart api      # reiniciar só a API
```

**Atualizar para uma versão nova:** faça antes uma cópia do banco, para poder voltar se
a migration nova der errado:

```bash
docker compose exec backup sh /usr/local/bin/backup.sh agora
git pull
docker compose up -d --build
```

A API aplica as migrations pendentes ao subir. Ela fica fora do ar por alguns segundos,
enquanto o contêiner novo sobe: aceitável para um instrutor, e o motivo de atualizar fora
do horário das aulas.

**Métricas** (porta interna, de dentro do servidor):
`docker compose exec api wget -qO- http://127.0.0.1:9100/metrics`.

## Backup e restauração

O porquê das escolhas está no [ADR 0009](adr/0009-backup-do-banco-em-servico-do-compose.md).
O job `producao` da CI faz uma cópia, restaura e confere os dados a cada push.

**Como funciona.** O serviço `backup` faz uma cópia (`pg_dump`, formato custom) ao subir e
depois a cada 24 horas, no volume `backups`, com nome em UTC
(`agenda-2026-12-01T030000Z.dump`). Cópias com mais de `BACKUP_RETENCAO_DIAS` dias
(padrão 14) são apagadas, mas só depois de uma cópia nova dar certo.

**Conferir.** `docker compose ps` mostra o `backup` como `healthy` enquanto a cópia mais
nova tiver menos de 26 horas; `unhealthy` quer dizer que o backup está falhando:

```bash
docker compose ps backup
docker compose logs backup                       # "cópia gravada" ou "a cópia FALHOU"
docker compose exec backup ls -lh /backups       # as cópias guardadas
```

**Cópia na hora** (antes de atualizar, por exemplo):
`docker compose exec backup sh /usr/local/bin/backup.sh agora`.

**Tirar uma cópia da VPS.** As cópias do volume somem se a VPS se perder. Uma vez por
semana, pelo menos, traga a mais nova para o seu computador:

```bash
# na VPS
docker compose exec backup ls -t /backups        # a primeira é a mais nova
docker compose cp backup:/backups/<arquivo> .
# no seu computador
scp deploy@<ip-da-vps>:agenda-volante/<arquivo> .
# na VPS, depois de conferir que chegou
rm <arquivo>
```

O arquivo tem dados pessoais dos alunos: guarde num lugar protegido (disco criptografado)
e apague as cópias antigas, como a retenção faz na VPS. O `.gitignore` ignora `*.dump`
para nenhuma cópia ir parar no repositório.

**Restaurar.** Apaga o banco atual e põe no lugar o conteúdo da cópia. O script pede que
você digite `RESTAURAR`, confere o arquivo, faz antes uma cópia do estado atual (para
desfazer, se o arquivo for o errado), para a API, restaura numa transação só (se falhar
no meio, nada muda) e sobe a API de novo:

```bash
# uma cópia que está no volume: traga para a pasta do projeto antes
docker compose cp backup:/backups/<arquivo> .
sh deploy/restaurar.sh <arquivo>
```

Numa VPS nova (a antiga se perdeu): siga os passos 2 a 5, mande a cópia do seu computador
com `scp` para a pasta do projeto e rode o mesmo `restaurar.sh`. A API aplica, ao subir, as
migrations que forem mais novas que a cópia.

> **Conta excluída volta com a restauração.** Uma cópia de antes de um aluno excluir a
> conta ainda tem o nome e o e-mail dele. Depois de restaurar, confira se alguém excluiu a
> conta nesse intervalo e exclua de novo ([`lgpd.md`](lgpd.md)).

## O que este roteiro ainda não cobre

- Cópia automática do backup para fora da VPS (storage externo): depende de escolher um
  provedor; por ora, é a cópia semanal à mão descrita acima.
- Monitoramento e alerta de queda: o `healthcheck` reinicia a API, mas ninguém é avisado.
- Atualização sem tempo fora do ar: exigiria duas instâncias da API e o limite de login
  compartilhado (ADR 0004).
