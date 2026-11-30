import { NextResponse } from "next/server";
import { getServerSession } from "next-auth/next";
import { authOptions } from "@/lib/auth";
import config from "@/lib/config";
import { prisma } from "@/lib/prisma";

export const runtime = "nodejs";
export const maxDuration = 60;
const IMAGE_CREDIT_COST = 4;
const PROVIDER_URL = "https://api.muapi.ai/api/v1";

async function refundOnce(generation) {
  await prisma.$transaction(async (tx) => {
    const claimed = await tx.imageGeneration.updateMany({
      where: { id: generation.id, refunded: false, status: "processing" },
      data: { refunded: true, status: "failed" },
    });
    if (claimed.count === 1) {
      await tx.user.update({
        where: { id: generation.userId },
        data: { credits: { increment: generation.creditCost } },
      });
    }
  });
}

export async function POST(req) {
  let generation;
  let reservedCredits = false;
  let userId;
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) {
      return NextResponse.json({ error: "Please sign in to generate an image." }, { status: 401 });
    }

    userId = session.user.id;
    const body = await req.json();
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    const size = ["1024x1024", "1792x1024", "1024x1792"].includes(body.size) ? body.size : "1024x1024";
    if (prompt.length < 5 || prompt.length > 3000) {
      return NextResponse.json({ error: "Please enter an image description between 5 and 3,000 characters." }, { status: 400 });
    }

    const apiKey = config.ai.apiKey;
    if (!apiKey) {
      return NextResponse.json({ error: "Image generation is not configured. Please check the MuAPI environment variable." }, { status: 503 });
    }

    const debit = await prisma.user.updateMany({
      where: { id: session.user.id, credits: { gte: IMAGE_CREDIT_COST } },
      data: { credits: { decrement: IMAGE_CREDIT_COST } },
    });
    if (debit.count !== 1) {
      const user = await prisma.user.findUnique({ where: { id: session.user.id }, select: { credits: true } });
      return NextResponse.json({ error: "You need 4 credits to generate an image.", credits: user?.credits ?? 0 }, { status: 402 });
    }

    reservedCredits = true;
    generation = await prisma.imageGeneration.create({
      data: { userId: session.user.id, prompt, creditCost: IMAGE_CREDIT_COST, providerCostUsd: 0 },
    });

    const response = await fetch(`${PROVIDER_URL}/flux-schnell-image`, {
      method: "POST",
      headers: { "x-api-key": apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({
        prompt,
        width: size === "1792x1024" ? 1792 : 1024,
        height: size === "1024x1792" ? 1792 : 1024,
        num_images: 1,
      }),
      cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok || typeof result.request_id !== "string") {
      console.error("[IMAGE_GENERATION_SUBMIT_ERROR]", response.status, result);
      await refundOnce(generation);
      return NextResponse.json({ error: "MuAPI could not start the image request. Your 4 credits have been returned." }, { status: 502 });
    }

    const actualProviderCost = Number(result?.cost?.amount_usd);
    generation = await prisma.imageGeneration.update({
      where: { id: generation.id },
      data: {
        requestId: result.request_id,
        ...(Number.isFinite(actualProviderCost) && actualProviderCost >= 0
          ? { providerCostUsd: actualProviderCost }
          : {}),
      },
    });
    return NextResponse.json({ generationId: generation.id, status: "processing", creditsCharged: IMAGE_CREDIT_COST });
  } catch (error) {
    console.error("[IMAGE_GENERATION_ERROR]", error);
    if (generation) {
      await refundOnce(generation).catch((refundError) => console.error("[IMAGE_REFUND_ERROR]", refundError));
    } else if (reservedCredits && userId) {
      await prisma.user.update({ where: { id: userId }, data: { credits: { increment: IMAGE_CREDIT_COST } } }).catch((refundError) => console.error("[IMAGE_REFUND_ERROR]", refundError));
    }
    return NextResponse.json({ error: "Something went wrong while starting image generation. Any reserved credits will be returned." }, { status: 500 });
  }
}

export async function GET(req) {
  try {
    const session = await getServerSession(authOptions);
    if (!session?.user?.id) return NextResponse.json({ error: "Please sign in." }, { status: 401 });
    const id = new URL(req.url).searchParams.get("id");
    if (!id) return NextResponse.json({ error: "A generation ID is required." }, { status: 400 });

    const generation = await prisma.imageGeneration.findFirst({
      where: { id, userId: session.user.id },
    });
    if (!generation) return NextResponse.json({ error: "Image request not found." }, { status: 404 });
    if (generation.status === "completed") {
      return NextResponse.json({ status: "completed", imageUrl: generation.imageUrl });
    }
    if (generation.status === "failed") {
      return NextResponse.json({ status: "failed", error: generation.error || "Image generation failed. Your credits were returned." });
    }
    if (!generation.requestId) return NextResponse.json({ status: "processing" });

    const response = await fetch(`${PROVIDER_URL}/predictions/${encodeURIComponent(generation.requestId)}/result`, {
      headers: { "x-api-key": config.ai.apiKey },
      cache: "no-store",
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      console.error("[IMAGE_GENERATION_POLL_ERROR]", response.status, result);
      return NextResponse.json({ status: "processing" });
    }

    const polledProviderCost = Number(result?.cost?.amount_usd);
    if (Number.isFinite(polledProviderCost) && polledProviderCost >= 0 &&
        polledProviderCost !== generation.providerCostUsd) {
      await prisma.imageGeneration.update({
        where: { id: generation.id },
        data: { providerCostUsd: polledProviderCost },
      });
    }

    if (result.status === "failed" || result.status === "cancelled") {
      await refundOnce(generation);
      await prisma.imageGeneration.update({
        where: { id: generation.id },
        data: { error: result.error || "MuAPI reported that image generation failed." },
      });
      return NextResponse.json({ status: "failed", error: "Image generation failed. Your 4 credits have been returned." });
    }

    if (result.status !== "completed") return NextResponse.json({ status: "processing" });

    const output = Array.isArray(result.outputs) ? result.outputs[0] : result.output;
    const imageUrl = typeof output === "string" ? output : output?.url;
    if (typeof imageUrl !== "string" || !imageUrl.startsWith("https://")) {
      await refundOnce(generation);
      await prisma.imageGeneration.update({
        where: { id: generation.id },
        data: { error: "MuAPI returned an invalid image URL." },
      });
      return NextResponse.json({ status: "failed", error: "The image result was invalid. Your 4 credits have been returned." });
    }

    await prisma.imageGeneration.update({
      where: { id: generation.id },
      data: { status: "completed", imageUrl },
    });
    return NextResponse.json({ status: "completed", imageUrl });
  } catch (error) {
    console.error("[IMAGE_GENERATION_STATUS_ERROR]", error);
    return NextResponse.json({ error: "Could not check image status." }, { status: 500 });
  }
}
