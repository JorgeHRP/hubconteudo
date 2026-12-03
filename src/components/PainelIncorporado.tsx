import { useEffect, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ExternalLink, Link2, Settings2, type LucideIcon } from "lucide-react";
import { toast } from "sonner";
import { useAuth } from "@/contexts/AuthContext";
import { supabase } from "@/integrations/supabase/client";
import { buscarPainel, salvarUrlPainel } from "@/data/store";
import type { PainelExternoChave } from "@/lib/types";
import { PageHeader } from "@/components/PageHeader";
import { EstadoVazio } from "@/components/EstadoVazio";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger,
} from "@/components/ui/dialog";

/**
 * Painel de tráfego: login automático com a sessão do Hub.
 *
 * O iframe abre direto. Sem sessão própria, o painel mostra a tela de entrar,
 * que pede o token ao Hub por postMessage; o Hub responde só para a origem
 * confiável e só ao iframe que ele mesmo montou. O painel chama a própria ponte
 * de dentro do iframe (mesma origem), então o cookie nasce numa resposta dele.
 *
 * Antes (até 03/12/2026) o Hub fazia o POST /entrar/ponte por fora e só então
 * montava o iframe: dependia de o navegador guardar o cookie de um fetch entre
 * origens e de a ponte responder em 8 s. Quando falhava, a primeira abertura
 * caía na tela de entrar e só a segunda abria.
 *
 * O token abre o Hub inteiro, então só vai para um endereço confiável: o definido
 * em PAINEL_TRAFEGO_ORIGEM (variável do container, via /config.js) ou, sem ela,
 * um subdomínio nosso em HTTPS. A URL do painel fica no banco e pode ser trocada
 * pela tela; trocar para outro lugar desliga a ponte em vez de entregar o token.
 */
const DOMINIOS_NOSSOS = ["conteudomar.tech", "conteudomartech.com.br"];

function origemConfiavel(urlPainel: string): string | null {
  let alvo: URL;
  try {
    alvo = new URL(urlPainel);
  } catch {
    return null;
  }
  const configurada =
    (window as { __CENTRAL_CONFIG__?: { painelTrafegoOrigem?: string } }).__CENTRAL_CONFIG__
      ?.painelTrafegoOrigem ||
    (import.meta.env.VITE_PAINEL_TRAFEGO_ORIGEM as string | undefined);
  if (configurada) {
    try {
      return new URL(configurada).origin === alvo.origin ? alvo.origin : null;
    } catch {
      return null;
    }
  }
  if (alvo.protocol !== "https:") return null;
  const nosso = DOMINIOS_NOSSOS.some(
    (d) => alvo.hostname === d || alvo.hostname.endsWith(`.${d}`),
  );
  return nosso ? alvo.origin : null;
}

/**
 * Casca para os painéis construídos fora da Central Interna.
 * Enquanto a URL não é configurada, mostra o estado vazio com o botão de configurar.
 */
export function PainelIncorporado({
  chave,
  icone,
  titulo,
  subtitulo,
  semCabecalho,
}: {
  chave: PainelExternoChave;
  icone: LucideIcon;
  titulo: string;
  subtitulo: string;
  /** Quando o painel vive dentro de uma aba, quem já tem cabeçalho é a página. */
  semCabecalho?: boolean;
}) {
  const { isMaster } = useAuth();
  const qc = useQueryClient();
  const [aberto, setAberto] = useState(false);
  const [url, setUrl] = useState("");

  const { data: painel } = useQuery({
    queryKey: ["painel", chave],
    queryFn: () => buscarPainel(chave),
  });

  // Só o painel de tráfego tem a ponte de login: responde ao pedido de sessão
  // que a tela de entrar do painel faz por postMessage.
  const quadro = useRef<HTMLIFrameElement>(null);
  const origemPonte = chave === "trafego" && painel?.url ? origemConfiavel(painel.url) : null;
  useEffect(() => {
    if (!origemPonte || !supabase) return;
    const cliente = supabase;
    const aoReceber = async (ev: MessageEvent) => {
      if (ev.origin !== origemPonte || ev.source !== quadro.current?.contentWindow) return;
      if ((ev.data as { tipo?: string } | null)?.tipo !== "painel-trafego:pedir-sessao") return;
      const { data } = await cliente.auth.getSession();
      const token = data.session?.access_token;
      if (!token) return;
      quadro.current?.contentWindow?.postMessage(
        { tipo: "painel-trafego:sessao", token },
        origemPonte,
      );
    };
    window.addEventListener("message", aoReceber);
    return () => window.removeEventListener("message", aoReceber);
  }, [origemPonte]);

  const salvar = useMutation({
    mutationFn: () => salvarUrlPainel(chave, url.trim() || null),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["painel", chave] });
      qc.invalidateQueries({ queryKey: ["paineis"] });
      setAberto(false);
      toast.success("Painel configurado");
    },
  });

  const configurar = (
    <Dialog
      open={aberto}
      onOpenChange={(v) => { setAberto(v); if (v) setUrl(painel?.url ?? ""); }}
    >
      <DialogTrigger asChild>
        <Button variant={painel?.url ? "outline" : "default"}>
          <Settings2 /> {painel?.url ? "Trocar URL" : "Configurar painel"}
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Configurar {titulo}</DialogTitle>
          <DialogDescription>
            Cole o endereço do painel. Ele roda embutido aqui dentro, sem sair da Central.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div>
            <Label htmlFor="painel-url">URL do painel</Label>
            <Input id="painel-url" className="mt-1.5" value={url} placeholder="https://…"
              onChange={(e) => setUrl(e.target.value)} />
            <p className="mt-1 text-xs text-muted-foreground">
              O painel precisa permitir ser embutido (sem <code>X-Frame-Options: DENY</code>).
              Se ele bloquear, o botão de abrir em nova aba continua funcionando.
            </p>
          </div>
          <Button className="w-full" onClick={() => salvar.mutate()}>Salvar</Button>
        </div>
      </DialogContent>
    </Dialog>
  );

  return (
    <div className="animate-fade-in flex h-full flex-col">
      {semCabecalho ? (
        <div className="mb-4 flex flex-wrap justify-end gap-2">
          {painel?.url && (
            <Button variant="outline" asChild>
              <a href={painel.url} target="_blank" rel="noreferrer">
                Abrir em nova aba <ExternalLink />
              </a>
            </Button>
          )}
          {isMaster && configurar}
        </div>
      ) : (
      <PageHeader
        icone={icone}
        titulo={titulo}
        subtitulo={subtitulo}
        acao={
          <div className="flex gap-2">
            {painel?.url && (
              <Button variant="outline" asChild>
                <a href={painel.url} target="_blank" rel="noreferrer">
                  Abrir em nova aba <ExternalLink />
                </a>
              </Button>
            )}
            {isMaster && configurar}
          </div>
        }
      />
      )}

      {painel?.url ? (
        <div className="min-h-[70vh] flex-1 overflow-hidden rounded-lg border bg-card">
          <iframe
            ref={quadro}
            src={painel.url}
            title={titulo}
            className="h-full min-h-[70vh] w-full"
            sandbox="allow-scripts allow-same-origin allow-forms allow-popups"
          />
        </div>
      ) : (
        <EstadoVazio
          icone={Link2}
          titulo="Painel ainda não conectado"
          descricao={
            isMaster
              ? "Cole a URL do painel para ele rodar embutido aqui dentro."
              : "Assim que a diretoria configurar o endereço, o painel aparece nesta tela."
          }
          acao={isMaster ? configurar : undefined}
        />
      )}
    </div>
  );
}
