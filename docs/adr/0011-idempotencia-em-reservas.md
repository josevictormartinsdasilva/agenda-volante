# 0011. Idempotência em `POST /aulas` com `Idempotency-Key` gravada na transação

- Status: aceito
- Data: 2026-12-07

## Contexto e problema

No celular com rede móvel instável, um aluno pode tocar em "Marcar aula", o servidor
confirmar a reserva e debitar 1 crédito, mas a resposta HTTP se perder no caminho. Sem
idempotência, o reenvio do mesmo `POST /aulas` falha com `409 HorarioOcupado` — mesmo sendo
a reserva do próprio aluno.

Como tornar `POST /aulas` seguro contra reenvios (inclusive simultâneos), sem adicionar
infraestrutura nova (como Redis) nem abrir brecha entre contas diferentes?

## Fatores de decisão

- A chave de idempotência precisa ser gravada na mesma transação que cria a aula, debita o
  crédito e registra o extrato (ADR 0002 e 0010): se a reserva falhar, a chave não fica
  presa; se a reserva passar, o retrato da resposta já existe no banco.
- Uma conta nunca pode enxergar ou conflitar com a chave de outra conta.
- Reutilizar a mesma chave com pedido diferente (outro horário ou outro aluno) precisa
  falhar com `409`, em vez de devolver silenciosamente uma aula errada.
- As chaves não devem crescer indefinidamente no banco nem sobreviver à exclusão da conta.

## Alternativas consideradas

1. **Tabela `ChaveDeIdempotencia` no Postgres, gravada na mesma `emTransacao`, escopada por
   `(usuarioId, chave)` com TTL** (escolhida): chave composta `(usuarioId, chave)`, colunas
   tipadas para reconstruir `{ aula, pacote }`, expiração configurável (`IDEMPOTENCIA_DURACAO_HORAS`,
   padrão 24 h), `ON DELETE CASCADE` em `Usuario` e limpeza horária no `server.ts`.
2. **Cache em memória (ou Redis) no middleware HTTP antes dos casos de uso.**
3. **Deduplicação implícita por `(alunoId, inicio)` sem cabeçalho.**

## Decisão

- `POST /aulas` aceita o cabeçalho opcional `Idempotency-Key` (1 a 128 caracteres, rejeitando
  string só de espaços com `400`).
- Antes de validar R1–R5, `reservarAula` busca `(usuarioId, chave)` válida (`expiraEm > agora`).
  Se existir:
  - com o mesmo `pedidoHash` (`${alunoId}:${inicio.toISOString()}`), devolve imediatamente o
    `{ aula, pacote }` salvo originalmente (`201`), sem debitar outro crédito;
  - com `pedidoHash` diferente, lança `ConflitoDeIdempotencia` (`409`).
- Dentro da mesma `emTransacao` da reserva, `tx.idempotencia.salvar` grava o retrato da
  resposta. Em duas requisições simultâneas com a mesma chave, a segunda falha por unicidade
  (ou saldo/horário), desfaz sua transação e reconsulta `idempotencia.buscar`: se o pedido
  for idêntico devolve o resultado da primeira; se for diferente lança `409`.
- A interface web (`web/js/aluno.js` e `web/js/instrutor.js`) gera uma `Idempotency-Key`
  por tentativa e a mantém em memória enquanto houver erro de rede (`status === 0`), para o
  próximo toque reaproveitar a mesma chave.

## Consequências

- Bom: reenvios sequenciais ou simultâneos do mesmo pedido nunca debitam em dobro e devolvem
  `201` com os mesmos dados originais, mesmo se a aula for cancelada depois.
- Bom: sem serviço externo adicional; reaproveita a transação do Postgres e a tarefa horária
  de limpeza de sessões e códigos.
- Bom: exclusão de conta (`DELETE /conta`) apaga automaticamente as chaves da conta.
- Ruim: clientes que não enviarem `Idempotency-Key` continuam com o comportamento padrão
  (`409` em reenvio). Mitigação: a interface web já envia a chave automaticamente, e o
  OpenAPI documenta o cabeçalho para clientes de API.

## Por que as outras alternativas foram descartadas

- **Cache em memória / middleware HTTP:** perderia chaves ao reiniciar a API, não funcionaria
  com múltiplas instâncias e ficaria fora da transação do banco (uma queda entre o commit e
  a gravação no cache quebraria a idempotência).
- **Deduplicação implícita por `(alunoId, inicio)`:** se o aluno reservasse, cancelasse e
  reservasse o mesmo horário de novo, ou se o instrutor tentasse reagendar, confundiria uma
  nova intenção legítima com um reenvio de rede.
