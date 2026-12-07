-- CreateEnum
CREATE TYPE "TipoMovimentacao" AS ENUM ('compra', 'reserva', 'devolucao', 'consumo', 'exclusao');

-- CreateTable
CREATE TABLE "MovimentacaoDeCredito" (
    "id" TEXT NOT NULL,
    "sequencia" SERIAL NOT NULL,
    "alunoId" TEXT NOT NULL,
    "tipo" "TipoMovimentacao" NOT NULL,
    "delta" INTEGER NOT NULL,
    "saldoApos" INTEGER NOT NULL,
    "aulaId" TEXT,
    "ocorridaEm" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "MovimentacaoDeCredito_pkey" PRIMARY KEY ("id"),
    CONSTRAINT "MovimentacaoDeCredito_saldoApos_nao_negativo" CHECK ("saldoApos" >= 0)
);

-- CreateIndex
CREATE INDEX "MovimentacaoDeCredito_alunoId_ocorridaEm_sequencia_idx" ON "MovimentacaoDeCredito"("alunoId", "ocorridaEm" DESC, "sequencia" DESC);

-- AddForeignKey
ALTER TABLE "MovimentacaoDeCredito" ADD CONSTRAINT "MovimentacaoDeCredito_alunoId_fkey" FOREIGN KEY ("alunoId") REFERENCES "Aluno"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MovimentacaoDeCredito" ADD CONSTRAINT "MovimentacaoDeCredito_aulaId_fkey" FOREIGN KEY ("aulaId") REFERENCES "Aula"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
