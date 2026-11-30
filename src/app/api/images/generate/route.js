import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import config from "@/lib/config";

export const runtime = "nodejs";

export async function POST(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Please sign in to generate an image." }, { status: 401 });
    }

    const body = await req.json();
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    const size = ["1024x1024", "1792x1024", "1024x1792"].includes(body.size)
      ? body.size
      : "1024x1024";

    if (prompt.length < 5 || prompt.length > 3000) {
      return NextResponse.json({ error: "Please enter an image description between 5 and 3,000 characters." }, { status: 400 });
    }

    const apiKey = config.ai.apiKey;
    if (!apiKey) {
      return NextResponse.json({ error: "Image generation is not configured yet. Please check the MuAPI environment variable." }, { status: 503 });
    }

    const response = await fetch("https://api.muapi.ai/v1/images/generations", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${apiKey}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "flux-schnell",
        prompt,
        n: 1,
        size,
      }),
      cache: "no-store",
    });

    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("[IMAGE_GENERATION_PROVIDER_ERROR]", response.status, result);
      return NextResponse.json(
        { error: "MuAPI could not generate that image. Check your MuAPI account balance and try again." },
        { status: 502 }
      );
    }

    const imageUrl = result?.data?.[0]?.url;
    if (!imageUrl || typeof imageUrl !== "string" || !imageUrl.startsWith("https://")) {
      console.error("[IMAGE_GENERATION_INVALID_RESPONSE]", result);
      return NextResponse.json({ error: "MuAPI returned an unexpected image response. Please try again." }, { status: 502 });
    }

    return NextResponse.json({ imageUrl });
  } catch (error) {
    console.error("[IMAGE_GENERATION_ERROR]", error);
    return NextResponse.json({ error: "Something went wrong while generating the image." }, { status: 500 });
  }
}
