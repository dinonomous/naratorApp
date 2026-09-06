/** @type {import('next').NextConfig} */
module.exports = {
  output: 'export',
  // Lets the renderer value-import main's PURE modules (kenBurnsGeometry,
  // clipPlan) so the program monitor composites with the render's own maths
  // instead of a second copy of it. Only import-free modules may be reached
  // this way — anything touching sharp/electron would be dragged into the
  // renderer bundle.
  experimental: { externalDir: true },
  distDir: process.env.NODE_ENV === 'production' ? '../app' : '.next',
  trailingSlash: true,
  images: {
    unoptimized: true,
  },
  webpack: (config) => config,
}
