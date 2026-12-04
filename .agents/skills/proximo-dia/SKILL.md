---
name: proximo-dia
description: >-
  Retoma o plano do Agenda Volante (`docs/plano.md`), identifica a próxima etapa
  pendente e conduz a execução seguindo as regras do projeto. Use quando o usuário
  pedir para retomar o plano, executar a próxima etapa ou avançar para o próximo item.
---

# Retomar o plano e executar a próxima etapa

1. Leia `docs/plano.md` (e, se todas as etapas estiverem concluídas, a fila "Próximos passos" de `README.md`) e identifique a próxima etapa pendente.
2. Informe qual é a etapa e liste, em poucas linhas, o que pretende criar ou alterar.
3. Espere a confirmação do usuário antes de escrever código (a menos que ele já tenha pedido para executar diretamente).
4. Implemente seguindo `AGENTS.md`, com testes escritos antes para regras de negócio e ajustes em `docs/openapi.yaml` quando houver alteração de contrato HTTP.
5. Rode `npm run lint`, `npm run lint:api`, `npm run typecheck`, `npm run test:coverage` e `npm run build` até ficar tudo verde.
6. Atualize o status em `docs/plano.md` e adicione uma linha em `docs/ia.md`.
7. Proponha mensagens de commit pequenas em Conventional Commits (português), sem commitar nem dar push sem autorização.
