import type { NextRequest } from "next/server";
import { NextResponse } from "next/server";
import { getAiBaseUrlError } from "@/lib/ai/url";
import { requireAdminFromRequest } from "@/lib/authz";
import {
  DEFAULT_AI_BASE_URL,
  getAiSummarySettings,
  getAiTranslateSettings,
  normalizeAiBaseUrl,
} from "@/lib/integration-settings";
import { testAiConnection } from "@/lib/integration-test";

interface TestBody {
  apiKey?: unknown;
  baseUrl?: unknown;
}

const KINDS = new Set(["summary", "translator"]);

// POST — admin only. Tests the AI provider fields currently in the form, which
// may not be saved yet. A blank API key falls back to the already-saved one for
// that section. Ad hoc only — never persists a result.
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ kind: string }> }
) {
  try {
    requireAdminFromRequest(request);
  } catch (e) {
    return e as Response;
  }

  const { kind } = await params;
  if (!KINDS.has(kind)) {
    return NextResponse.json({ error: "Not found." }, { status: 404 });
  }

  let body: TestBody;
  try {
    body = (await request.json()) as TestBody;
  } catch {
    return NextResponse.json({ error: "Invalid request." }, { status: 400 });
  }

  const baseUrl =
    (typeof body.baseUrl === "string" ? body.baseUrl.trim() : "") ||
    DEFAULT_AI_BASE_URL;
  const baseUrlError = getAiBaseUrlError(baseUrl);
  if (baseUrlError) {
    return NextResponse.json(
      { ok: false, message: baseUrlError },
      { status: 400 }
    );
  }

  let apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  if (!apiKey) {
    const saved =
      kind === "summary"
        ? await getAiSummarySettings()
        : await getAiTranslateSettings();
    if (
      saved?.apiKey &&
      normalizeAiBaseUrl(saved.baseUrl) !== normalizeAiBaseUrl(baseUrl)
    ) {
      return NextResponse.json(
        {
          ok: false,
          message: "Re-enter the API key to test a different base URL.",
        },
        { status: 400 }
      );
    }
    apiKey = saved?.apiKey ?? "";
  }

  if (!apiKey) {
    return NextResponse.json(
      { ok: false, message: "Fill in the API key first." },
      { status: 400 }
    );
  }

  const result = await testAiConnection({ apiKey, baseUrl });
  return NextResponse.json(result);
}
