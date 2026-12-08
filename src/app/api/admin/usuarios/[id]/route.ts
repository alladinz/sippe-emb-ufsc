import { NextResponse } from "next/server";
import { auth } from "@/lib/auth/auth";
import { db } from "@/db";
import { user, member, studyPlans } from "@/db/schema";
import { and, eq, or, ne, isNull, sql } from "drizzle-orm";
import { normalizeEmailInput } from "@/lib/auth/roles";

export async function PATCH(
  request: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const session = await auth.api.getSession();

  if (!session) {
    return new NextResponse("Unauthorized", { status: 401 });
  }

  // Check role: only 'chefe' and 'coordenador'
  const userMember = await db.query.member.findFirst({
    where: and(
      eq(member.userId, session.user.id),
      or(eq(member.role, "chefe"), eq(member.role, "coordenador"))
    ),
  });

  if (!userMember) {
    return new NextResponse("Forbidden", { status: 403 });
  }

  const { id } = await params;
  const { email, status } = await request.json();
  const normalizedEmail = typeof email === "string" && email.trim()
    ? normalizeEmailInput(email)
    : undefined;

  try {
    // Check if email already exists
    if (normalizedEmail) {
        const existing = await db.query.user.findFirst({
            where: and(
              sql`lower(trim(${user.email})) = ${normalizedEmail}`,
              ne(user.id, id)
            )
        });
        if (existing) {
            return new NextResponse("Este e-mail já está cadastrado no sistema.", { status: 400 });
        }
    }

    await db.transaction(async (tx) => {
      await tx.update(user)
        .set({
          ...(normalizedEmail !== undefined ? { email: normalizedEmail } : {}),
          status: status || 'active',
          updatedAt: new Date(),
        })
        .where(eq(user.id, id));

      if (normalizedEmail) {
        await tx.update(studyPlans)
          .set({
            contact: normalizedEmail,
            updatedAt: new Date(),
          })
          .where(and(
            eq(studyPlans.userId, id),
            eq(studyPlans.status, 'draft'),
            or(isNull(studyPlans.contact), sql`trim(${studyPlans.contact}) = ''`)
          ));
      }
    });

    return new NextResponse("OK", { status: 200 });
  } catch (error: unknown) {
    const errorMessage = error instanceof Error ? error.message : "Erro ao atualizar usuário";
    return new NextResponse(errorMessage, { status: 500 });
  }
}
