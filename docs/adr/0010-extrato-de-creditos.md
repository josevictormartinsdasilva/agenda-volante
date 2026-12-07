# 0010. Extrato de créditos como livro-razão gravado na mesma transação do saldo

- Status: aceito
- Data: 2026-12-07

## Contexto e problema

`Pacote.saldo` guarda apenas o número atual de créditos do aluno (ADR 0002). Embora o saldo
esteja protegido contra concorrência por comandos atômicos e `CHECK (saldo >= 0)`, um
contador mutável não responde perguntas comuns no uso real: quantos pacotes foram comprados,
qual aula consumiu um crédito, se um cancelamento devolveu ou consumiu o crédito (R6) e o
que aconteceu com o saldo ao excluir uma conta.

Como dar histórico auditável ao saldo sem quebrar a atomicidade de R5/R6 nem exigir
varreduras caras a cada reserva?

## Fatores de decisão

- Saldo e extrato nunca podem divergir: qualquer falha que desfaça a alteração do saldo
  precisa desfazer o registro do extrato, e vice-versa.
- As garantias de concorrência do ADR 0002 (`debitar`/`creditar` atômicos + `CHECK`)
  continuam valendo sem trava pessimista adicional.
- A ordenação do extrato precisa ser determinística mesmo quando duas movimentações ocorrem
  no mesmo milissegundo (comum em testes e ações encadeadas).
- O modelo continua simples, sem eventos assíncronos nem projeções fora da transação.

## Alternativas consideradas

1. **Saldo materializado (`Pacote.saldo`) + tabela `MovimentacaoDeCredito` *append-only* na
   mesma transação** (escolhida): cada caso de uso que altera ou consome crédito grava o
   registro no livro-razão dentro da mesma `emTransacao`, usando o `pacote.saldo` real
   devolvido pelo banco.
2. **Remover `Pacote.saldo` e calcular o saldo com `SUM(delta)` em toda consulta/reserva.**
3. **Registrar movimentações apenas em log estruturado (pino).**

## Decisão

- Nova tabela `MovimentacaoDeCredito` (imutável, sem `UPDATE` nem `DELETE` na aplicação) com
  `tipo` (`compra`, `reserva`, `devolucao`, `consumo`, `exclusao`), `delta`, `saldoApos`
  (com `CHECK (saldoApos >= 0)`), `aulaId` opcional, `ocorridaEm` e `sequencia` (`SERIAL`)
  para desempate determinístico em consultas ordenadas por `(ocorridaEm DESC, sequencia DESC)`.
- Todos os cinco eventos de crédito gravam sua movimentação na mesma `emTransacao` que altera
  o pacote:
  - `registrarPacote`: `compra` (`delta = +quantidade`);
  - `reservarAula`: `reserva` (`delta = -1`);
  - `cancelarAula`: `devolucao` (`delta = +1`) quando R6 devolve o crédito, ou `consumo`
    (`delta = 0`) quando R6 retém o crédito, para o extrato explicar o destino da aula;
  - `retirarDisponibilidade` com aula confirmada: `devolucao` (`delta = +1`);
  - `excluirConta`: `exclusao` (`delta = -saldo`, `saldoApos = 0`) quando havia saldo.
- Com isso, vale sempre a invariante `SUM(delta) === Pacote.saldo`.
- Exposição HTTP: `GET /meu-extrato` (papel `aluno`) e `GET /alunos/:id/extrato` (papel
  `instrutor`). Na interface web, o extrato é carregado sob demanda ao expandir a seção,
  evitando N+1 na lista de alunos.

## Consequências

- Bom: toda alteração de saldo tem trilha imutável, auditável e consistente sob falha ou
  concorrência.
- Bom: a reserva continua executando o mesmo `UPDATE ... WHERE saldo >= 1` sem `SUM` nem
  trava extra na tabela de movimentações.
- Ruim: existe redundância controlada entre `Pacote.saldo` e a soma dos `delta`. Mitigação:
  só os casos de uso alteram os dois, sempre na mesma `emTransacao`, e o teste de contrato
  cobre o rollback de movimentações.
- Ruim: contas criadas antes desta migration não terão movimentações retroativas para o
  saldo anterior (em ambiente novo/produção, a tabela nasce junto do sistema).

## Por que as outras alternativas foram descartadas

- **Calcular saldo por `SUM(delta)`:** obrigaria a serializar ou travar a tabela por aluno a
  cada reserva para garantir R5 (`saldo >= 0`), perdendo a simplicidade do `UPDATE` atômico
  do ADR 0002.
- **Apenas logs estruturados:** logs são rotacionados (limite de tamanho no Compose, ADR
  0008), não participam da transação do banco e não podem ser consultados pelo aluno nem
  pelo instrutor na interface.
