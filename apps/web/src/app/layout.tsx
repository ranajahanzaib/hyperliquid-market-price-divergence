import type { Metadata } from "next";
import "./globals.css";
export const metadata: Metadata = {
  title: "Basis Observatory · Market Microstructure Research",
  description:
    "Historical spot and perpetual market basis research for Hyperliquid.",
};
export default function RootLayout({
  children,
}: Readonly<{ children: React.ReactNode }>) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
