import { FileText } from "lucide-react";
import type { MouseEvent, ReactNode } from "react";
import { toast } from "sonner";
import { getImageWorkbenchApi, getWorkbenchErrorMessage } from "@/lib/image-workbench-api";

function localPath(url: string): string | undefined {
  let file = url;
  if (/^file:/i.test(url)) {
    if (!/^file:\/\//i.test(url)) return;
    try {
      const parsed = new URL(url);
      if (parsed.host) return;
      file = parsed.pathname.replace(/^\/(?=[a-z]:\/)/i, "");
    } catch { return; }
  }
  try { file = decodeURIComponent(file); } catch { /* Keep literal percent characters. */ }
  if (file.length <= 4096 && !/[\r\n\0]/u.test(file) && /^(?:\/(?![\\/])|[a-z]:[\\/])/i.test(file)) return file;
}

type MarkdownNode = {
  type: string;
  url?: string;
  identifier?: string;
  data?: Record<string, unknown>;
  children?: MarkdownNode[];
};

export function remarkAssistantFileLinks() {
  return (tree: MarkdownNode): void => {
    const definitions = new Map<string, string>();
    const links: MarkdownNode[] = [];
    function collect(node: MarkdownNode): void {
      if (node.type === "definition" && node.identifier && node.url) definitions.set(node.identifier, node.url);
      if (node.type === "link" || node.type === "linkReference") links.push(node);
      node.children?.forEach(collect);
    }
    collect(tree);
    for (const link of links) {
      const file = localPath(link.url ?? definitions.get(link.identifier ?? "") ?? "");
      if (file) link.data = { ...link.data, hName: "tuda-file-link", hProperties: { path: file } };
    }
  };
}

export function AssistantFileLink({ path, children }: { path?: string; children?: ReactNode }) {
  if (!path) return <span>{children}</span>;
  const showMenu = async (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault();
    event.stopPropagation();
    try {
      await getImageWorkbenchApi().showAssistantFileMenu(path);
    } catch (error) {
      toast.error(getWorkbenchErrorMessage(error));
    }
  };
  return (
    <button
      type="button"
      aria-haspopup="menu"
      className="rounded-sm break-words text-left font-medium underline decoration-muted-foreground/60 underline-offset-[3px] hover:text-primary"
      onClick={showMenu}
      onContextMenu={showMenu}
    >
      <FileText className="mr-1 inline-block size-3.5 align-[-2px]" aria-hidden="true" />
      {children}
    </button>
  );
}
