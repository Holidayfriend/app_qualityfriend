import type { MetadataRoute } from "next";

export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "QualityFriend",
    short_name: "QualityFriend",
    description: "Hotel Operations, einfach organisiert.",
    start_url: "/dashboard",
    scope: "/",
    display: "standalone",
    background_color: "#f7f6f3",
    theme_color: "#1c2233",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
