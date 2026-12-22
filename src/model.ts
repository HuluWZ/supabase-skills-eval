export interface Completion {
  text: string;
  promptTokens: number;
  outputTokens: number;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One Gemini generateContent call with retry on rate limits and 5xx. */
export async function complete(opts: {
  apiKey: string;
  model: string;
  system?: string;
  user: string;
  temperature: number;
}): Promise<Completion> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${opts.model}:generateContent`;
  const body = {
    ...(opts.system ? { systemInstruction: { parts: [{ text: opts.system }] } } : {}),
    contents: [{ role: "user", parts: [{ text: opts.user }] }],
    generationConfig: { temperature: opts.temperature },
  };
  let lastErr = "";
  for (let attempt = 0; attempt < 7; attempt++) {
    const res = await fetch(url, {
      method: "POST",
      headers: { "content-type": "application/json", "x-goog-api-key": opts.apiKey },
      body: JSON.stringify(body),
    });
    if (res.ok) {
      const j = (await res.json()) as {
        candidates?: { content?: { parts?: { text?: string }[] } }[];
        usageMetadata?: { promptTokenCount?: number; candidatesTokenCount?: number };
      };
      const text = (j.candidates?.[0]?.content?.parts ?? []).map((p) => p.text ?? "").join("");
      if (!text.trim()) {
        lastErr = `empty reply (finishReason=${(j as { candidates?: { finishReason?: string }[] }).candidates?.[0]?.finishReason ?? "none"})`;
        await sleep(1500);
        continue;
      }
      return {
        text,
        promptTokens: j.usageMetadata?.promptTokenCount ?? 0,
        outputTokens: j.usageMetadata?.candidatesTokenCount ?? 0,
      };
    }
    lastErr = `${res.status} ${(await res.text()).slice(0, 200)}`;
    if (res.status !== 429 && res.status < 500) break;
    await sleep(2000 * 2 ** attempt);
  }
  throw new Error(`model call failed: ${lastErr}`);
}

/** Pull the SQL out of the model's reply: the first ```sql block, else the whole text. */
export function extractSql(reply: string): string {
  const m = reply.match(/```(?:sql|postgresql|pgsql)?\s*\n([\s\S]*?)```/i);
  return (m ? m[1] : reply).trim();
}
