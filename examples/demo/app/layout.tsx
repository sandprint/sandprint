import type { ReactNode } from "react";
import "./style.css";

export const metadata = { title: "Sandprint demo" };

export default function Layout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <header>
          <strong>Sandprint demo</strong>
          <nav>
            <a href="/">Your data</a>
            <a href="/wall">Wall</a>
            <a href="/database">Database</a>
          </nav>
        </header>
        <main>{children}</main>
      </body>
    </html>
  );
}
