-- CreateTable
CREATE TABLE "ChaveDeIdempotencia" (
    "usuarioId" TEXT NOT NULL,
    "chave" TEXT NOT NULL,
    "pedidoHash" TEXT NOT NULL,
    "aulaId" TEXT NOT NULL,
    "alunoId" TEXT NOT NULL,
    "aulaInicio" TIMESTAMPTZ(3) NOT NULL,
    "aulaFim" TIMESTAMPTZ(3) NOT NULL,
    "saldoApos" INTEGER NOT NULL,
    "expiraEm" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "ChaveDeIdempotencia_pkey" PRIMARY KEY ("usuarioId","chave")
);

-- CreateIndex
CREATE INDEX "ChaveDeIdempotencia_expiraEm_idx" ON "ChaveDeIdempotencia"("expiraEm");

-- AddForeignKey
ALTER TABLE "ChaveDeIdempotencia" ADD CONSTRAINT "ChaveDeIdempotencia_usuarioId_fkey" FOREIGN KEY ("usuarioId") REFERENCES "Usuario"("id") ON DELETE CASCADE ON UPDATE CASCADE;
