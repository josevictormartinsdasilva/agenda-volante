---
name: verificar
description: >-
  Roda todas as verificações de qualidade do CI do Agenda Volante (lint, lint:api,
  typecheck, test:coverage e build) e explica qualquer falha antes de corrigir.
  Use quando o usuário pedir para verificar o projeto, checar se está pronto para CI
  ou rodar a bateria de validações.
---

# Verificar projeto (espelho do CI)

Execute os comandos abaixo nesta ordem:

1. `npm run lint`
2. `npm run lint:api`
3. `npm run typecheck`
4. `npm run test:coverage`
5. `npm run build`

## Como reportar

- **Se algo falhar:** explique a causa em linguagem simples e proponha a correção antes de aplicá-la (a menos que o usuário já tenha pedido para corrigir diretamente).
- **Se tudo passar:** informe a quantidade de testes executados/pulados (lembrando que os testes de contrato Prisma são pulados sem `TEST_DATABASE_URL`), a cobertura de linhas e branches e confirme se o CI deve ficar verde.
