import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';

/**
 * O Compose de produção não roda neste ambiente (sem Docker), então as garantias de
 * segurança dele ficam presas aqui, lendo o arquivo. O CI ainda confere a sintaxe com
 * `docker compose config` e o Caddyfile com `caddy validate`.
 */
interface Servico {
  image?: string;
  build?: unknown;
  ports?: string[];
  environment?: Record<string, string | number>;
  restart?: string;
  depends_on?: Record<string, { condition: string }>;
  volumes?: string[];
  logging?: { driver?: string; options?: Record<string, string> };
}

const compose = parse(readFileSync('docker-compose.prod.yml', 'utf8')) as {
  services: Record<string, Servico>;
  volumes?: Record<string, unknown>;
};
const caddyfile = readFileSync('deploy/Caddyfile', 'utf8');
const scriptDeBackup = readFileSync('deploy/backup.sh', 'utf8');
const scriptDeRestauracao = readFileSync('deploy/restaurar.sh', 'utf8');
const { api, db, proxy, backup } = compose.services;

describe('docker-compose.prod.yml', () => {
  it('tem os quatro serviços: api, backup, db e proxy', () => {
    expect(Object.keys(compose.services).sort()).toEqual(['api', 'backup', 'db', 'proxy']);
  });

  it('só o proxy publica portas, e só 80 e 443', () => {
    expect(api.ports).toBeUndefined();
    expect(db.ports).toBeUndefined();
    expect(backup.ports).toBeUndefined();
    expect(proxy.ports).toEqual(['80:80', '443:443']);
  });

  it('a API exige HTTPS no cookie e confia no X-Forwarded-For do proxy', () => {
    expect(String(api.environment?.COOKIE_SEGURO)).toBe('true');
    expect(String(api.environment?.TRUST_PROXY)).toBe('true');
  });

  it('não tem senha de banco padrão: sem POSTGRES_PASSWORD no .env, o Compose recusa subir', () => {
    expect(String(db.environment?.POSTGRES_PASSWORD)).toMatch(/^\$\{POSTGRES_PASSWORD:\?.+\}$/);
    expect(String(api.environment?.DATABASE_URL)).toContain('${POSTGRES_PASSWORD:?');
    expect(readFileSync('docker-compose.prod.yml', 'utf8')).not.toContain('agenda_dev');
  });

  it('a porta de métricas não aparece fora do Compose (ADR 0004)', () => {
    const publicadas = Object.values(compose.services).flatMap((s) => s.ports ?? []);
    expect(publicadas.join(' ')).not.toContain('9100');
  });

  it('o proxy só sobe com a API pronta e guarda os certificados num volume', () => {
    expect(proxy.depends_on?.api.condition).toBe('service_healthy');
    expect(proxy.volumes).toContain('caddy_data:/data');
    expect(compose.volumes).toHaveProperty('caddy_data');
    expect(compose.volumes).toHaveProperty('dbdata');
  });

  it('todo serviço volta sozinho e tem o log limitado', () => {
    for (const [nome, servico] of Object.entries(compose.services)) {
      expect(servico.restart, nome).toBe('unless-stopped');
      expect(servico.logging?.options?.['max-size'], nome).toBeDefined();
      expect(servico.logging?.options?.['max-file'], nome).toBeDefined();
    }
  });
});

describe('backup do banco (etapa 6b)', () => {
  it('usa a mesma imagem do banco: o pg_dump tem a versão do servidor', () => {
    expect(backup.image).toBe(db.image);
  });

  it('só começa com o banco pronto e usa a mesma senha obrigatória', () => {
    expect(backup.depends_on?.db.condition).toBe('service_healthy');
    expect(String(backup.environment?.PGHOST)).toBe('db');
    expect(String(backup.environment?.PGPASSWORD)).toMatch(/^\$\{POSTGRES_PASSWORD:\?.+\}$/);
  });

  it('guarda as cópias num volume próprio, e o script entra só para leitura', () => {
    expect(backup.volumes).toContain('backups:/backups');
    expect(backup.volumes).toContain('./deploy/backup.sh:/usr/local/bin/backup.sh:ro');
    expect(compose.volumes).toHaveProperty('backups');
  });

  it('a retenção é configurável, com padrão de 14 dias', () => {
    expect(String(backup.environment?.BACKUP_RETENCAO_DIAS)).toBe('${BACKUP_RETENCAO_DIAS:-14}');
  });

  it('fica unhealthy se a cópia mais nova tiver mais de 26 horas', () => {
    const teste = (backup as Servico & { healthcheck?: { test?: string[] } }).healthcheck?.test;
    expect(teste?.join(' ')).toContain('-mmin -1560');
  });
});

describe('deploy/backup.sh', () => {
  it('nunca deixa uma cópia pela metade com o nome final: grava em .parcial e renomeia', () => {
    expect(scriptDeBackup).toMatch(/pg_dump[^\n]*--format=custom[^\n]*"\$parcial"/);
    expect(scriptDeBackup).toMatch(/mv "\$parcial" "\$final"/);
  });

  it('confere que a cópia é legível antes de aceitá-la', () => {
    expect(scriptDeBackup).toMatch(/pg_restore --list "\$parcial"/);
  });

  it('cria os arquivos só para o dono (há dado pessoal neles)', () => {
    expect(scriptDeBackup).toMatch(/^umask 077$/m);
  });

  it('apaga só as cópias completas mais velhas que a retenção e exige retenção >= 1', () => {
    expect(scriptDeBackup).toMatch(/find \/backups -name 'agenda-\*\.dump' -mtime/);
    expect(scriptDeBackup).toMatch(/-lt 1/);
  });
});

describe('deploy/restaurar.sh', () => {
  it('pede confirmação antes de sobrescrever o banco', () => {
    expect(scriptDeRestauracao).toContain('RESTAURAR');
  });

  it('guarda o estado atual antes de restaurar', () => {
    expect(scriptDeRestauracao).toMatch(/backup\.sh agora/);
  });

  it('para a API, recria o schema public limpo e restaura numa transação única com ON_ERROR_STOP', () => {
    expect(scriptDeRestauracao).toMatch(/docker compose stop api/);
    expect(scriptDeRestauracao).toMatch(/umask 077/);
    expect(scriptDeRestauracao).toMatch(/DROP SCHEMA public CASCADE/);
    expect(scriptDeRestauracao).toMatch(/CREATE SCHEMA public/);
    expect(scriptDeRestauracao).toMatch(/pg_restore[^\n]*--no-owner[^\n]*--no-privileges[^\n]*-f -/);
    expect(scriptDeRestauracao).toMatch(/psql[^\n]*--single-transaction[^\n]*ON_ERROR_STOP=1/);
    expect(scriptDeRestauracao).toMatch(/docker compose up -d --wait api/);
  });
});

describe('deploy/Caddyfile', () => {
  it('atende o domínio do .env e repassa para a API na rede interna', () => {
    expect(caddyfile).toContain('{$DOMINIO}');
    expect(caddyfile).toMatch(/reverse_proxy\s+api:3000/);
  });

  it('manda o navegador usar só HTTPS (HSTS)', () => {
    expect(caddyfile).toMatch(/Strict-Transport-Security\s+"max-age=\d+/);
  });

  it('só repassa para a porta da API, nunca para a de métricas (ADR 0004)', () => {
    const destinos = [...caddyfile.matchAll(/^\s*reverse_proxy\s+(\S+)/gm)].map((m) => m[1]);
    expect(destinos).toEqual(['api:3000']);
  });
});
