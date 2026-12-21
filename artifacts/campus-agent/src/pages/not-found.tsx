import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Icons } from "@/components/icons";

export default function NotFound() {
  return (
    <main className="cf-inner grid min-h-dvh place-items-center p-4">
      <div className="cf-inner-card w-full max-w-md p-8 text-center">
        <span className="cf-inner-icon mb-4">
          <Icons.searchCode aria-hidden="true" />
        </span>
        <h1 className="cf-inner-heading">404 找不到頁面</h1>
        <p className="mb-6 mt-2 text-sm text-muted-foreground">你要找的頁面不存在。</p>
        <Button asChild className="cf-inner-cta">
          <Link href="/">回到首頁</Link>
        </Button>
      </div>
    </main>
  );
}
