/** @type {import('next').NextConfig} */
const nextConfig = {
  // The Dockerfile sets NEXT_OUTPUT=standalone to get a self-contained server.js.
  output: process.env.NEXT_OUTPUT === "standalone" ? "standalone" : undefined,
  // Question diagrams are served by our VPS: the question bank under /quest-images/,
  // newly uploaded ones under /quest-uploads/ (src/lib/imageStore.ts). The Cloudinary
  // entry covers images uploaded through the Cloudinary uploader.
  // Lets next/image load them; plain <img> tags don't need this.
  images: {
    remotePatterns: [
      { protocol: "https", hostname: "quest.devaneclasses.tech", pathname: "/quest-images/**" },
      { protocol: "https", hostname: "quest.devaneclasses.tech", pathname: "/quest-uploads/**" },
      { protocol: "https", hostname: "res.cloudinary.com", pathname: "/rbpepl7c/**" },
    ],
  },
  experimental: {
    // Headless Chrome for question-paper PDFs is loaded at runtime, not bundled.
    // Redis and BullMQ load their drivers at runtime, which bundling would break.
    serverComponentsExternalPackages: ["pdfjs-dist", "puppeteer-core", "@sparticuz/chromium", "bullmq", "ioredis"],
    // pdf.js runs without a real Worker in Node and instead does
    // `import("./pdf.worker.mjs")` at runtime. Output-file tracing can't
    // follow that dynamic import, so on Vercel the worker file was missing
    // from the function bundle ("Cannot find module .../pdf.worker.mjs").
    outputFileTracingIncludes: {
      "/api/papers/upload": ["./node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs"],
      // The Chrome build is unpacked from these at runtime, and the fonts are
      // read from disk into each paper; tracing sees neither.
      "/api/question-paper-pdf": [
        "./node_modules/@sparticuz/chromium/bin/**",
        "./node_modules/@fontsource/noto-sans/files/noto-sans-{latin,latin-ext,greek}-{400-normal,400-italic,700-normal}.woff2",
        "./node_modules/@fontsource/noto-serif/files/noto-serif-{latin,latin-ext,greek}-{400-normal,400-italic,700-normal}.woff2",
        "./node_modules/@fontsource/noto-sans-math/files/noto-sans-math-latin-400-normal.woff2",
      ],
    },
  },
};

export default nextConfig;
