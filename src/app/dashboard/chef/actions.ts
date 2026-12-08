"use server";

import { auth } from "@/lib/auth/auth";
import { db } from "@/db";
import { universityCourses, studyPlans, courses, bibliography, member, semesters, organization, user, session, account, invitation, notifications, systemSettings } from "@/db/schema";
import { eq, inArray } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { v4 as uuidv4 } from "uuid";
import fs from "fs";
import path from "path";

import { createNotification } from "@/lib/notifications";
import {
    ALLOWED_SYSTEM_SETTING_KEYS,
    DEFAULT_GOOGLE_SHEETS_RANGE,
    SYSTEM_SETTING_KEYS,
    extractSpreadsheetId,
    normalizeSheetRange,
} from "@/lib/sheets/sheetsConfig";

interface RawBibliographyItem {
    authors?: string;
    details?: string;
    full?: string;
}

interface RawCourse {
    code?: string;
    name?: string;
    phase?: string | number;
    workload_hours?: string | number;
    description?: string;
    syllabus?: string;
    bibliography?: {
        basic?: (string | RawBibliographyItem)[];
        complementary?: (string | RawBibliographyItem)[];
    };
    basic_bibliography?: RawBibliographyItem[];
    complementary_bibliography?: RawBibliographyItem[];
}

async function verifyChef() {
    const session = await auth.api.getSession();

    if (!session) throw new Error("Não autenticado");

    const chefMembership = await db.query.member.findFirst({
        where: (m, { and, eq }) => and(
            eq(m.userId, session.user.id),
            eq(m.role, "chefe")
        )
    });

    if (!chefMembership) {
        throw new Error("Não autorizado: Apenas o Chefe de Departamento pode realizar esta ação");
    }

    return { session, chefMembership };
}

export async function importMasterCoursesAction(coursesList: RawCourse[], graduation: string) {
    await verifyChef();
    await processCoursesBatch(coursesList, graduation);
    revalidatePath("/dashboard/chef");
}

async function persistSystemSetting(key: string, value: string, userId: string) {
    const existing = await db.query.systemSettings.findFirst({
        where: eq(systemSettings.key, key)
    });

    if (existing) {
        await db.update(systemSettings)
            .set({ value, updatedAt: new Date(), updatedBy: userId })
            .where(eq(systemSettings.key, key));
    } else {
        await db.insert(systemSettings).values({
            key,
            value,
            updatedAt: new Date(),
            updatedBy: userId
        });
    }
}

export async function updateSystemSettingAction(key: string, value: string) {
    const { session } = await verifyChef();

    if (!ALLOWED_SYSTEM_SETTING_KEYS.includes(key)) {
        throw new Error("Chave de configuração inválida ou não permitida.");
    }

    await persistSystemSetting(key, value, session.user.id);
    revalidatePath("/dashboard/chef");
}

export async function updateGoogleSheetsConfigAction(input: {
    spreadsheetInput: string;
    range?: string;
}): Promise<{ spreadsheetId: string; range: string }> {
    const { session } = await verifyChef();

    const idResult = extractSpreadsheetId(input.spreadsheetInput);
    if (!idResult.ok) {
        throw new Error(idResult.error);
    }

    const defaultRange =
        process.env.GOOGLE_SHEETS_RANGE || DEFAULT_GOOGLE_SHEETS_RANGE;
    const rangeResult = normalizeSheetRange(input.range, defaultRange);
    if (!rangeResult.ok) {
        throw new Error(rangeResult.error);
    }

    await persistSystemSetting(
        SYSTEM_SETTING_KEYS.GOOGLE_SHEETS_SPREADSHEET_ID,
        idResult.id,
        session.user.id
    );
    await persistSystemSetting(
        SYSTEM_SETTING_KEYS.GOOGLE_SHEETS_RANGE,
        rangeResult.range,
        session.user.id
    );

    revalidatePath("/dashboard/chef");
    return { spreadsheetId: idResult.id, range: rangeResult.range };
}

export async function syncMasterDataFolderAction(isCli: boolean = false) {
    if (!isCli) {
        await verifyChef();
    }
    
    const gradMap: Record<string, string> = {
        "aero": "Engenharia Aeroespacial",
        "auto": "Engenharia Automotiva",
        "cientec": "Ciência e Tecnologia",
        "ferro": "Engenharia Ferroviária e Metroviária",
        "meca": "Engenharia Mecatrônica",
        "naval": "Engenharia Naval",
        "infra": "Engenharia Civil de Infraestrutura",
        "tlog": "Engenharia de Transportes e Logística"
    };

    const jsonDir = path.join(process.cwd(), "public", "json");
    console.log("Tentando ler diretório de disciplinas em:", jsonDir);
    
    if (!fs.existsSync(jsonDir)) {
        // Fallback for some serverless environments
        const fallbackDir = path.join(process.cwd(), ".next/server/vendor-chunks/public/json");
        if (fs.existsSync(fallbackDir)) {
            // Found it in a weird place
        } else {
            throw new Error(`Diretório de disciplinas não encontrado. Caminho tentado: ${jsonDir}`);
        }
    }

    const files = fs.readdirSync(jsonDir).filter(f => f.endsWith(".json"));
    
    for (const file of files) {
        const filePath = path.join(jsonDir, file);
        const content = fs.readFileSync(filePath, "utf-8");
        const data = JSON.parse(content);
        
        // Handle variations in JSON structure
        const coursesList = data.disciplines || data;
        
        // Extract year from filename (e.g. ppc_auto_2016.json -> 2016)
        const yearMatch = file.match(/_(\d{4})\.json$/);
        const year = yearMatch ? yearMatch[1] : "2016";

        // Extract slug from filename (e.g. ppc_aero_2016.json -> aero)
        const slug = file.replace("ppc_", "").replace(`_${year}.json`, "").replace(".json", "").toLowerCase();
        const graduationName = gradMap[slug] || slug.toUpperCase();
        
        await processCoursesBatch(coursesList, graduationName, year);
    }

    if (!isCli) {
        revalidatePath("/dashboard/chef");
    }
}

async function processCoursesBatch(coursesList: RawCourse[], graduation: string, year: string = "2016") {
    for (const rawCourse of coursesList) {
        // Normalization
        let code = rawCourse.code?.trim();
        const name = rawCourse.name?.trim();
        
        if (!name) continue;

        // Small delay to prevent overwhelming the connection
        await new Promise(resolve => setTimeout(resolve, 50));

        // Retry logic for DB operations
        let retries = 3;
        while (retries > 0) {
            try {
                // If code is missing (bug in JSON), try to find by Name
                if (!code) {
                    const matchByName = await db.query.universityCourses.findFirst({
                        where: (c, { sql }) => sql`LOWER(${c.name}) = LOWER(${name})`
                    });
                    if (matchByName) {
                        code = matchByName.code;
                    } else {
                        // If still no code, we can't reliably identify it for assignment
                        console.warn(`Skipping course without code: ${name}`);
                        break; // Exit retry loop
                    }
                }

                // Clean phase string ("1ª" -> 1)
                const phase = typeof rawCourse.phase === 'string' 
                    ? parseInt(rawCourse.phase.replace(/\D/g, "")) 
                    : rawCourse.phase;
                    
                // Clean workload ("72" -> 72)
                const workload = typeof rawCourse.workload_hours === 'string'
                    ? parseInt(rawCourse.workload_hours)
                    : rawCourse.workload_hours;

                // Normalize Bibliography (support both string arrays and object arrays)
                const normalizedBib = {
                    basic: [] as { authors: string, details: string }[],
                    complementary: [] as { authors: string, details: string }[]
                };

                if (rawCourse.bibliography && !Array.isArray(rawCourse.bibliography)) {
                    normalizedBib.basic = (rawCourse.bibliography.basic || []).map((b) => typeof b === 'string' ? { authors: "", details: b } : { authors: b.authors || "", details: b.details || b.full || "" });
                    normalizedBib.complementary = (rawCourse.bibliography.complementary || []).map((b) => typeof b === 'string' ? { authors: "", details: b } : { authors: b.authors || "", details: b.details || b.full || "" });
                } else {
                    // Support new structure: basic_bibliography: [{authors: "", details: ""}]
                    normalizedBib.basic = (rawCourse.basic_bibliography || []).map((b) => ({
                        authors: b.authors || "",
                        details: b.details || b.full || ""
                    }));
                    normalizedBib.complementary = (rawCourse.complementary_bibliography || []).map((b) => ({
                        authors: b.authors || "",
                        details: b.details || b.full || ""
                    }));
                }

                // Deduplication & Upsert
                // We group by (code, name) as requested
                const existing = await db.query.universityCourses.findFirst({
                    where: (c, { and, eq, sql }) => and(
                        eq(c.code, code as string),
                        sql`LOWER(${c.name}) = LOWER(${name as string})`
                    )
                });

                if (existing) {
                    // Update and append graduation if new
                    const currentGrads = existing.graduation?.split(", ") || [];
                    const newGrads = currentGrads.includes(graduation) 
                        ? currentGrads 
                        : [...currentGrads, graduation];

                    const currentCurriculums = existing.curriculum?.split(", ") || [];
                    const newCurriculums = currentCurriculums.includes(year)
                        ? currentCurriculums
                        : [...currentCurriculums, year];

                    await db.update(universityCourses).set({
                        phase: (typeof phase !== 'number' || isNaN(phase)) ? existing.phase : phase,
                        workloadHours: (typeof workload !== 'number' || isNaN(workload)) ? existing.workloadHours : workload,
                        syllabus: rawCourse.description || rawCourse.syllabus || existing.syllabus,
                        bibliography: normalizedBib.basic.length > 0 ? normalizedBib : existing.bibliography,
                        graduation: newGrads.sort().join(", "),
                        curriculum: newCurriculums.sort().join(", "),
                        updatedAt: new Date(),
                    }).where(eq(universityCourses.id, existing.id));
                } else {
                    await db.insert(universityCourses).values({
                        code,
                        name,
                        curriculum: year,
                        phase: (typeof phase !== 'number' || isNaN(phase)) ? null : phase,
                        workloadHours: (typeof workload !== 'number' || isNaN(workload)) ? null : workload,
                        syllabus: rawCourse.description || rawCourse.syllabus,
                        bibliography: normalizedBib,
                        graduation: graduation,
                        updatedAt: new Date(),
                    });
                }
                
                break; // Success!
            } catch (err) {
                retries--;
                if (retries === 0) {
                    console.error(`Failed to process course ${code || name} after 3 retries:`, err);
                    throw err;
                }
                console.warn(`Retry ${3 - retries} for course ${code || name}...`);
                await new Promise(resolve => setTimeout(resolve, 500)); // Wait before retry
            }
        }
    }
}

export async function updateUniversityCourseAction(id: string, data: Partial<RawCourse>) {
    await verifyChef();
    
    // Normalize data
    const updatePayload: Partial<typeof universityCourses.$inferInsert> = {
        updatedAt: new Date()
    };

    if (data.code) updatePayload.code = data.code;
    if (data.name) updatePayload.name = data.name;
    if (data.description) updatePayload.syllabus = data.description;
    if (data.syllabus) updatePayload.syllabus = data.syllabus;
    if (data.bibliography) updatePayload.bibliography = data.bibliography;

    if (data.phase !== undefined) {
        updatePayload.phase = typeof data.phase === 'string' 
            ? parseInt(data.phase.replace(/\D/g, "")) 
            : data.phase;
    }

    if (data.workload_hours !== undefined) {
        updatePayload.workloadHours = typeof data.workload_hours === 'string'
            ? parseInt(data.workload_hours)
            : data.workload_hours;
    }

    await db.update(universityCourses)
        .set(updatePayload)
        .where(eq(universityCourses.id, id));
    revalidatePath("/dashboard/chef");
}

export async function deleteUniversityCourseAction(id: string) {
    await verifyChef();
    await db.delete(universityCourses).where(eq(universityCourses.id, id));
    revalidatePath("/dashboard/chef");
}

export async function clearMasterDatabaseAction() {
    await verifyChef();
    await db.delete(universityCourses);
    revalidatePath("/dashboard/chef");
}

export async function upsertSemesterAction(name: string, startDate: string, endDate: string, holidays: { date: string, description: string }[] = []) {
    await verifyChef();
    
    const start = new Date(startDate);
    const end = new Date(endDate);
    
    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
        throw new Error("Datas inválidas");
    }

    await db.insert(semesters).values({
        name,
        startDate: start,
        endDate: end,
        holidays,
        updatedAt: new Date(),
    })
    .onConflictDoUpdate({
        target: semesters.name,
        set: {
            startDate: start,
            endDate: end,
            holidays,
            updatedAt: new Date(),
        }
    });

    revalidatePath("/dashboard/chef");
}

export async function updateSemesterAction(id: string, name: string, startDate: string, endDate: string, holidays: { date: string, description: string }[] = []) {
    await verifyChef();
    
    const start = new Date(startDate);
    const end = new Date(endDate);
    
    if (isNaN(start.getTime()) || isNaN(end.getTime())) {
        throw new Error("Datas inválidas");
    }

    await db.update(semesters)
        .set({
            name,
            startDate: start,
            endDate: end,
            holidays,
            updatedAt: new Date(),
        })
        .where(eq(semesters.id, id));
    
    revalidatePath("/dashboard/chef");
}

export async function deleteSemesterAction(id: string) {
    await verifyChef();
    await db.delete(semesters).where(eq(semesters.id, id));
    revalidatePath("/dashboard/chef");
}

export async function addUserAction(email: string, name: string, role: string, organizationId?: string) {
    await verifyChef();
    const normalizedEmail = email.trim().toLowerCase();

    // Ensure Departamento exists if role is chefe or secretario
    let targetOrgId = organizationId;
    if (role === "chefe" || role === "secretario") {
        let depto = await db.query.organization.findFirst({
            where: eq(organization.slug, "departamento")
        });

        if (!depto) {
            const newId = uuidv4();
            [depto] = await db.insert(organization).values({
                id: newId,
                name: "Departamento",
                slug: "departamento",
                createdAt: new Date(),
            }).returning();
        }
        targetOrgId = depto.id;
    }

    if (!targetOrgId && role === "coordenador") {
        throw new Error("Coordenadores devem estar vinculados a uma graduação.");
    }

    // Check if user exists
    let existingUser = await db.query.user.findFirst({
        where: (u, { sql }) => sql`lower(trim(${u.email})) = ${normalizedEmail}`
    });

    if (!existingUser) {
        // Create user
        const newId = uuidv4();
        [existingUser] = await db.insert(user).values({
            id: newId,
            email: normalizedEmail,
            name: name.trim(),
            emailVerified: false,
            createdAt: new Date(),
            updatedAt: new Date(),
        }).returning();
    }

    // Add member if we have an org
    if (targetOrgId) {
        await db.insert(member).values({
            id: uuidv4(),
            userId: existingUser.id,
            organizationId: targetOrgId,
            role,
            createdAt: new Date(),
        });
    } else {
        // If it's a professor without specific org, we might need a default 'CTJ' or similar,
        // but based on request "not necessary a graduation", we might skip member record 
        // or link to a generic one. Let's create a "Geral" org if none provided.
        let general = await db.query.organization.findFirst({
            where: eq(organization.slug, "geral")
        });
        if (!general) {
            const newId = uuidv4();
            [general] = await db.insert(organization).values({
                id: newId,
                name: "Geral",
                slug: "geral",
                createdAt: new Date(),
            }).returning();
        }
        await db.insert(member).values({
            id: uuidv4(),
            userId: existingUser.id,
            organizationId: general.id,
            role,
            createdAt: new Date(),
        });
    }

    revalidatePath("/dashboard/chef");
}

export async function updateUserAccessAction(memberId: string, role: string, organizationId?: string) {
    await verifyChef();
    
    const updateData: { role: string; organizationId?: string } = { role };
    if (organizationId) {
        updateData.organizationId = organizationId;
    }

    await db.update(member).set(updateData).where(eq(member.id, memberId));
    revalidatePath("/dashboard/chef");
}

export async function removeMemberAction(memberId: string) {
    await verifyChef();
    await db.delete(member).where(eq(member.id, memberId));
    revalidatePath("/dashboard/chef");
}

export async function deleteUserAccountAction(userId: string) {
    await verifyChef();
    
    // Check if user exists
    const existing = await db.query.user.findFirst({
        where: eq(user.id, userId)
    });
    if (!existing) return;

    await db.transaction(async (tx) => {
        // Study plans references user.
        await tx.delete(studyPlans).where(eq(studyPlans.userId, userId));
        
        await tx.delete(session).where(eq(session.userId, userId));
        await tx.delete(account).where(eq(account.userId, userId));
        await tx.delete(member).where(eq(member.userId, userId));
        await tx.delete(invitation).where(eq(invitation.inviterId, userId));
        
        try {
            await tx.delete(notifications).where(eq(notifications.userId, userId));
        } catch {
            // skip if error
        }

        // 2. Finally delete the user
        await tx.delete(user).where(eq(user.id, userId));
    });

    revalidatePath("/dashboard/chef");
}

export async function bulkDeleteUsersAction(userIds: string[]) {
    await verifyChef();
    if (!userIds || userIds.length === 0) return;

    await db.transaction(async (tx) => {
        await tx.delete(studyPlans).where(inArray(studyPlans.userId, userIds));
        await tx.delete(session).where(inArray(session.userId, userIds));
        await tx.delete(account).where(inArray(account.userId, userIds));
        await tx.delete(member).where(inArray(member.userId, userIds));
        await tx.delete(invitation).where(inArray(invitation.inviterId, userIds));
        try {
            await tx.delete(notifications).where(inArray(notifications.userId, userIds));
        } catch {}
        await tx.delete(user).where(inArray(user.id, userIds));
    });

    revalidatePath("/dashboard/chef");
}

export async function bulkRemoveMembersAction(memberIds: string[]) {
    await verifyChef();
    if (!memberIds || memberIds.length === 0) return;
    
    await db.delete(member).where(inArray(member.id, memberIds));
    revalidatePath("/dashboard/chef");
}

export async function assignTeacherToCourseAction(
    teacherId: string,
    courseId: string,
    semester: string,
    organizationIds: string[]
) {
    if (!organizationIds || organizationIds.length === 0) {
        throw new Error("Selecione ao menos um curso/graduação.");
    }

    const { session } = await verifyChef();

    // 1. Get metadata & teacher info
    const metadata = await db.query.universityCourses.findFirst({
        where: eq(universityCourses.id, courseId)
    });

    if (!metadata) throw new Error("Metadados da disciplina não encontrados");

    const targetTeacher = await db.query.user.findFirst({
        where: eq(user.id, teacherId),
        columns: { id: true, name: true, email: true },
    });

    // Fetch the selected organizations to get their names
    const selectedOrgs = await db.query.organization.findMany({
        where: inArray(organization.id, organizationIds)
    });

    if (selectedOrgs.length === 0) {
        throw new Error("Nenhum curso válido encontrado.");
    }

    const settings = await db.query.systemSettings.findMany();
    const globalEvaluationRules =
        settings.find((s) => s.key === "DEFAULT_FINAL_EVALUATION")?.value ||
        `O(a) aluno(a) com **frequência suficiente** e **média das notas entre três (3,0) e cinco vírgula cinco (5,5)** terá direito a uma **nova avaliação** no final do semestre que versará sobre todo o conteúdo da disciplina, conforme o que dispõe o **§ 2º do Art. 70 e § 3º do Art. 71 da Resolução nº 17/Cun/97**. Neste caso, a **média final** será calculada através da **média aritmética simples** entre a média das notas das avaliações feitas durante o semestre e a nota obtida na nova avaliação. A **nota mínima de aprovação é seis (6,0)**.

Caso o(a) aluno(a) **não compareça a 75% da carga horária** da disciplina estará **automaticamente reprovado com nota 0,0(zero)**, independentemente da sua média nas avaliações individuais, conforme dispõem no **Art. 69 § 2º da Resolução 017/CUn/97**.

Os(as) alunos(as) que eventualmente faltarem em alguma avaliação que foram perdidas por motivos extremos, mediante justificativa; dentro do prazo de **3 (três) dias úteis** após a avaliação conforme o que dispõe o **Art. 74, da Resolução 017/CUn/97**, poderão solicitar na secretaria acadêmica do Centro de Engenharias da Mobilidade o pedido de **segunda chamada**. Após a análise do pedido e seu deferimento, os(as) alunos(as) poderão realizar a avaliação de segunda chamada na data, no local e horário definido no cronograma.`;

    // Graduation Mapping
    const GRADUATION_MAP: Record<string, string> = {
        "Ciência e Tecnologia": "601",
        "Engenharia Aeroespacial": "602",
        "Engenharia Automotiva": "603",
        "Engenharia Ferroviária e Metroviária": "604",
        "Engenharia Mecatrônica": "605",
        "Engenharia Naval": "606",
        "Engenharia Civil de Infraestrutura": "607",
        "Engenharia de Transportes e Logística": "608",
        "Engenharia de Transporte e Logística": "608",
    };

    const phaseStr = metadata.phase ? metadata.phase.toString().padStart(2, '0') : "00";

    // Process Prerequisites (Fetch names for codes)
    let formattedPrerequisites = "";
    if (metadata.prerequisites && Array.isArray(metadata.prerequisites) && (metadata.prerequisites as string[]).length > 0) {
        const prereqCodes = metadata.prerequisites as string[];
        const prereqMetadata = await db.query.universityCourses.findMany({
            where: inArray(universityCourses.code, prereqCodes)
        });
        
        formattedPrerequisites = prereqCodes.map(code => {
            const m = prereqMetadata.find(p => p.code === code);
            return m ? `${code} - ${m.name}` : code;
        }).join("; ");
    }

    const creditsValue = metadata.workloadHours ? Math.floor(metadata.workloadHours / 18) : null;
    const bib = metadata.bibliography as { basic?: (string | RawBibliographyItem)[], complementary?: (string | RawBibliographyItem)[] } | null;

    const createdPlanIds: string[] = [];

    await db.transaction(async (tx) => {
        for (const org of selectedOrgs) {
            const gradCode = GRADUATION_MAP[org.name] || "000";
            const automatedClassIdentifier = `${phaseStr}${gradCode}`;

            // Create 1 individual Study Plan per course/class
            const [newPlan] = await tx.insert(studyPlans).values({
                userId: teacherId,
                organizationId: org.id,
                status: "draft",
                semester: semester,
                courseName: org.name,
                contact: targetTeacher?.email || null,
                syllabus: metadata.syllabus,
                prerequisites: formattedPrerequisites,
                campus: "Campus de Joinville",
                center: "Centro Tecnológico de Joinville",
                universityAcronym: "UFSC",
                finalEvaluationRules: globalEvaluationRules,
            }).returning();

            await tx.insert(courses).values({
                studyPlanId: newPlan.id,
                code: metadata.code,
                name: metadata.name,
                workload: metadata.workloadHours,
                classType: "Teórica",
                credits: creditsValue,
                classIdentifier: automatedClassIdentifier,
            });

            const buildBibItems = (items: (string | RawBibliographyItem)[] | undefined, type: "basic" | "complementary") => {
                if (!items || !Array.isArray(items)) return [];
                const rowsToInsert: {
                    studyPlanId: string;
                    type: "basic" | "complementary";
                    author: string;
                    title: string;
                    year: number | null;
                    publisher: string | null;
                    isbn: string | null;
                }[] = [];

                for (const item of items) {
                    let fullReference = "";
                    if (typeof item === 'object' && item !== null) {
                        const authors = (item.authors || "").trim();
                        const details = (item.details || item.full || "").trim();
                        fullReference = (authors && details) ? `${authors}. ${details}` : (authors || details);
                    } else if (typeof item === 'string') {
                        fullReference = item;
                    }
                    if (!fullReference) continue;
                    rowsToInsert.push({
                        studyPlanId: newPlan.id,
                        type,
                        author: "Referência",
                        title: fullReference,
                        year: null,
                        publisher: null,
                        isbn: null,
                    });
                }
                return rowsToInsert;
            };

            const bibRows = [
                ...buildBibItems(bib?.basic, "basic"),
                ...buildBibItems(bib?.complementary, "complementary"),
            ];
            if (bibRows.length > 0) {
                await tx.insert(bibliography).values(bibRows);
            }

            createdPlanIds.push(newPlan.id);
        }
    });

    // Create notification(s) for the professor
    for (const planId of createdPlanIds) {
        await createNotification({
            userId: teacherId,
            type: 'novo_plano',
            title: 'Novo plano de ensino para preencher',
            message: `${session.user.name} criou o rascunho de plano para ${metadata.code} - ${metadata.name}`,
            planId,
        });
    }

    revalidatePath("/dashboard/chef");
    revalidatePath("/dashboard/study-plans");

    return { count: createdPlanIds.length, ids: createdPlanIds };
}

export async function toggleActiveSemesterAction(id: string) {
    await verifyChef();
    
    // Set all to false
    await db.update(semesters).set({ ativo: false });
    
    // Set selected to true
    await db.update(semesters).set({ ativo: true }).where(eq(semesters.id, id));
    
    revalidatePath("/dashboard/chef");
}
