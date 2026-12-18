import { supabase } from '@/integrations/supabase/client';
import { portalCall } from '@/lib/portal';

export type FinalidadeEnvio = 'dependente' | 'peculio' | 'indicacao' | 'foto' | 'assinatura';

interface OpcoesEnvio {
  nome?: string;
  /** Mesmo lote = mesma pasta para os arquivos de uma solicitação. */
  lote?: string;
  grupo?: string;
  alvoTipo?: 'associado' | 'dependente';
  alvoId?: string;
}

/**
 * Envia um arquivo pelo portal. A função protegida confere a sessão, o perfil,
 * o tipo e o tamanho, define o caminho e devolve um link de envio de uso único.
 */
export async function enviarArquivoPortal(
  finalidade: FinalidadeEnvio,
  arquivo: Blob,
  opcoes: OpcoesEnvio = {},
): Promise<string> {
  const nome = opcoes.nome || (arquivo as File).name || 'arquivo';
  const autorizado = await portalCall<{ bucket: string; path: string; upload_token: string }>('upload_url', {
    finalidade,
    nome_arquivo: nome.slice(0, 200),
    content_type: arquivo.type || 'application/octet-stream',
    tamanho: arquivo.size,
    lote: opcoes.lote,
    grupo: opcoes.grupo,
    alvo_tipo: opcoes.alvoTipo,
    alvo_id: opcoes.alvoId,
  });

  const { error } = await supabase.storage
    .from(autorizado.bucket)
    .uploadToSignedUrl(autorizado.path, autorizado.upload_token, arquivo, { contentType: arquivo.type });
  if (error) throw new Error(`Falha ao enviar "${nome}".`);
  return autorizado.path;
}

/** Foto ou assinatura: envia, valida o conteúdo no servidor e grava no cadastro. */
export async function enviarMidiaPortal(
  finalidade: 'foto' | 'assinatura',
  arquivo: Blob,
  alvoTipo: 'associado' | 'dependente',
  alvoId: string,
): Promise<string> {
  const path = await enviarArquivoPortal(finalidade, arquivo, { alvoTipo, alvoId });
  const { url } = await portalCall<{ url: string }>('midia_confirmar', {
    finalidade,
    alvo_tipo: alvoTipo,
    alvo_id: alvoId,
    path,
  });
  return url;
}
