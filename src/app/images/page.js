"use client";

import { useState } from "react";
import { useSession, signIn } from "next-auth/react";

export default function ImageGeneratorPage() {
  const { data: session, status } = useSession();
  const [prompt, setPrompt] = useState("");
  const [size, setSize] = useState("1024x1024");
  const [imageUrl, setImageUrl] = useState("");
  const [error, setError] = useState("");
  const [generating, setGenerating] = useState(false);
  const [credits, setCredits] = useState(null);

  const handleGenerate = async (event) => {
    event.preventDefault();
    setError("");
    setImageUrl("");
    setGenerating(true);
    try {
      const response = await fetch("/api/images/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ prompt, size }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(data.error || "Image generation failed.");
      const generationId = data.generationId;
      if (!generationId) throw new Error("The image request did not return a tracking ID.");
      let result = null;
      for (let attempt = 0; attempt < 40; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 2000));
        const statusResponse = await fetch(`/api/images/generate?id=${encodeURIComponent(generationId)}`, { cache: "no-store" });
        const statusData = await statusResponse.json();
        if (!statusResponse.ok) throw new Error(statusData.error || "Could not check image status.");
        if (statusData.status === "completed") { result = statusData; break; }
        if (statusData.status === "failed") throw new Error(statusData.error || "Image generation failed. Credits were returned.");
      }
      if (!result?.imageUrl) throw new Error("Image generation is taking longer than expected. Your request may still be processing; check back shortly.");
      setImageUrl(result.imageUrl);
    } catch (err) {
      setError(err.message || "Image generation failed. Please try again.");
    } finally {
      setGenerating(false);
    }
  };

  if (status === "loading") {
    return <main className="min-h-screen bg-zinc-950 text-white p-8">Loading your workspace…</main>;
  }

  if (!session?.user) {
    return (
      <main className="min-h-screen bg-zinc-950 text-white flex flex-col items-center justify-center px-6 text-center">
        <h1 className="text-3xl font-bold mb-3">AI Image Generator</h1>
        <p className="text-zinc-400 mb-6">Sign in to create original images for your business.</p>
        <button onClick={() => signIn("google")} className="rounded-xl bg-indigo-600 px-6 py-3 font-semibold hover:bg-indigo-500">Sign in with Google</button>
      </main>
    );
  }

  return (
    <main className="min-h-screen bg-zinc-950 text-white px-4 py-10">
      <div className="mx-auto max-w-4xl">
        <div className="mb-8">
          <p className="text-sm font-semibold uppercase tracking-[0.2em] text-indigo-400">LeadFlow AI Studio</p>
          <h1 className="mt-2 text-3xl font-bold sm:text-4xl">AI Image Generator</h1>
          <p className="mt-3 max-w-2xl text-zinc-400">Create original visuals for social posts and business promotions from a written description.</p>
        </div>

        <form onSubmit={handleGenerate} className="rounded-2xl border border-zinc-800 bg-zinc-900/70 p-5 sm:p-7">
          <label htmlFor="image-prompt" className="mb-2 block text-sm font-semibold text-zinc-200">Describe the image you want</label>
          <textarea
            id="image-prompt"
            value={prompt}
            onChange={(event) => setPrompt(event.target.value)}
            maxLength={3000}
            minLength={5}
            required
            rows={5}
            placeholder="Example: A polished promotional photo for a modern plumbing company, a technician inspecting a clean kitchen sink, bright natural lighting, professional commercial photography…"
            className="w-full resize-y rounded-xl border border-zinc-700 bg-zinc-950 p-4 text-sm text-white outline-none focus:border-indigo-500"
          />
          <div className="mt-4 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
            <div>
              <label htmlFor="image-size" className="mb-2 block text-sm font-semibold text-zinc-200">Image format</label>
              <select id="image-size" value={size} onChange={(event) => setSize(event.target.value)} className="rounded-lg border border-zinc-700 bg-zinc-950 px-3 py-2 text-sm text-white">
                <option value="1024x1024">Square — social post</option>
                <option value="1792x1024">Landscape — Facebook / LinkedIn</option>
                <option value="1024x1792">Portrait — stories / reels</option>
              </select>
            </div>
            <button type="submit" disabled={generating || prompt.trim().length < 5} className="rounded-xl bg-indigo-600 px-6 py-3 font-semibold transition hover:bg-indigo-500 disabled:cursor-not-allowed disabled:opacity-50">
              {generating ? "Creating image…" : "Generate image"}
            </button>
          </div>
          <p className="mt-4 text-xs text-amber-300/90">Each image uses 4 LeadFlow credits. Failed image requests are automatically refunded.</p>
        </form>

        {error && <div role="alert" className="mt-5 rounded-xl border border-red-500/30 bg-red-500/10 p-4 text-sm text-red-300">{error}</div>}
        {generating && <div className="mt-8 rounded-2xl border border-zinc-800 bg-zinc-900 p-8 text-center text-zinc-300">Your image is being created. This may take a little while…</div>}
        {imageUrl && (
          <section className="mt-8 rounded-2xl border border-zinc-800 bg-zinc-900 p-4 sm:p-6">
            <h2 className="mb-4 text-lg font-semibold">Your generated image</h2>
            <img src={imageUrl} alt={prompt} className="h-auto w-full rounded-xl" />
            <a href={imageUrl} target="_blank" rel="noreferrer" className="mt-4 inline-flex rounded-lg border border-zinc-700 px-4 py-2 text-sm font-semibold text-zinc-200 hover:bg-zinc-800">Open image in new tab</a>
          </section>
        )}
      </div>
    </main>
  );
}
