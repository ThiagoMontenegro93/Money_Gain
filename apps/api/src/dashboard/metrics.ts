import { Controller, Get, Injectable, Query } from '@nestjs/common';
import { computeBusinessMetrics, todayISO } from '@lendcontrol/core';
import { AuthUser, CurrentUser, isAdmin } from '../common/auth';
import { PrismaService } from '../common/prisma.service';
import { c, iso, today } from '../common/util';
import { toEngineInstallment, toEngineLoan } from '../loans/loan-mapper';

/**
 * Métricas do negócio (GET /dashboard/metrics?months=3|6|12|24).
 * O cálculo fica no core (computeBusinessMetrics) para o modo teste do app dar o mesmo resultado.
 * Operador vê só a própria carteira; dono/gestor vê tudo e o quadro por funcionário.
 */
@Injectable()
export class MetricsService {
  constructor(private prisma: PrismaService) {}

  async get(u: AuthUser, months?: string) {
    const admin = isAdmin(u);
    const [loans, payments, renegs] = await Promise.all([
      this.prisma.loan.findMany({
        where: { ...(admin ? {} : { lenderUserId: u.id }), status: { not: 'CANCELADO' } },
        include: {
          installments: { where: { status: 'PENDENTE' } },
          client: { select: { id: true, fullName: true } },
          lender: { select: { id: true, name: true } },
        },
      }),
      this.prisma.payment.findMany({
        where: { status: 'APROVADO', ...(admin ? {} : { loan: { lenderUserId: u.id } }) },
        select: { loanId: true, paidAt: true, value: true, principalPart: true, interestPart: true, finePart: true, extraPart: true, commissionPart: true },
      }),
      this.prisma.renegotiation.findMany({
        where: admin ? {} : { oldLoan: { lenderUserId: u.id } },
        select: { oldLoanId: true, writeOff: true, discount: true, createdAt: true },
      }),
    ]);
    return computeBusinessMetrics({
      asOf: today(),
      months: Number(months),
      admin,
      loans: loans.map((l) => ({
        id: l.id,
        clientId: l.client.id,
        clientName: l.client.fullName,
        lenderId: l.lender.id,
        lenderName: l.lender.name,
        principalCents: c(l.principal),
        saldoDevedorCents: c(l.saldoDevedor),
        status: l.status,
        isProjection: l.isProjection,
        releaseDate: iso(l.releaseDate)!,
        method: l.method,
        type: l.type,
        schedule: l.schedule,
        engine: toEngineLoan(l),
        installments: l.installments.map(toEngineInstallment),
      })),
      payments: payments.map((p) => ({
        loanId: p.loanId,
        paidAt: iso(p.paidAt)!,
        valueCents: c(p.value),
        principalCents: c(p.principalPart),
        interestCents: c(p.interestPart),
        fineCents: c(p.finePart),
        extraCents: c(p.extraPart),
        commissionCents: c(p.commissionPart),
      })),
      renegotiations: renegs.map((r) => ({ oldLoanId: r.oldLoanId, writeOffCents: c(r.writeOff), discountCents: c(r.discount), date: todayISO(r.createdAt) })),
    });
  }
}

@Controller('dashboard')
export class MetricsController {
  constructor(private metrics: MetricsService) {}

  @Get('metrics')
  get(@CurrentUser() u: AuthUser, @Query('months') months?: string) {
    return this.metrics.get(u, months);
  }
}
