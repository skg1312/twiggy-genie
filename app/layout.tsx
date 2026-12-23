import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Bricolage_Grotesque, Newsreader } from "next/font/google";
import "./globals.css";

// Two clearly different families: a characterful grotesque for the interface, a text serif for Genie's own voice.
const sans = Bricolage_Grotesque({ subsets: ["latin"], variable: "--font-sans", display: "swap" });
const serif = Newsreader({ subsets: ["latin"], variable: "--font-serif", display: "swap", style: ["normal", "italic"] });

export const metadata: Metadata = {
  title: { default: "Twiggy Genie", template: "%s | Twiggy Genie" },
  description: "Order food by saying what you feel like. Genie knows your diet and allergies and waits for your yes before it orders.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${sans.variable} ${serif.variable}`}>
      <body>{children}</body>
    </html>
  );
}
