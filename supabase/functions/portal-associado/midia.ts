// Envio protegido de arquivos e dados da carteirinha.
// Toda operação parte da sessão já validada no servidor; identificadores vindos
// do cliente só são aceitos depois de conferidos contra o banco.
import type { SupabaseClient } from 'npm:@supabase/supabase-js@2';
import { sha256Hex } from '../_shared/portalSession.ts';
import {
  REGRAS,
  alvoPermitido,
  caminhoMidiaValido,
  conteudoConfere,
  montarCaminho,
  perfilPodeEnviar,
  prefixoMidia,
  validarArquivo,
  type AlvoTipo,
  type Finalidade,
} from './midiaRegras.ts';

type Sessao = { aid: string; did: string | null };
type Resposta = { status: number; body: Record<string, unknown> };

const erro = (status: number, mensagem: string): Resposta => ({ status, body: { error: mensagem } });

async function auditar(admin: SupabaseClient, acao: string, sessao: Sessao, detalhes: Record<string, unknown>) {
  try {
    await admin.from('audit_logs').insert({
      action: acao,
      entity: 'portal_arquivo',
      entity_id: sessao.did ?? sessao.aid,
      modulo: 'portal',
      origem: 'portal_associado',
      criticidade: 'media',
      details: { perfil_sessao: sessao.did ? 'dependente' : 'titular', associado_id: sessao.aid, ...detalhes },
    });
  } catch (e) {
    console.error('auditoria_portal:', e instanceof Error ? e.message : 'erro');
  }
}

/** Sessão revogada, cadastro inativo ou dependente desvinculado não operam. */
async function contexto(admin: SupabaseClient, sessao: Sessao, token: string) {
  const { data: reg } = await admin
    .from('portal_sessions')
    .select('revoked_at')
    .eq('session_token_hash', await sha256Hex(token))
    .maybeSingle();
  if (reg?.revoked_at) return null;

  const { data: titular } = await admin
    .from('associados')
    .select('id, matricula, status')
    .eq('id', sessao.aid)
    .maybeSingle();
  if (!titular || titular.status !== 'regular') return null;

  const { data: deps } = await admin
    .from('dependentes')
    .select('id, status')
    .eq('associado_id', sessao.aid);
  const ativos = (deps || []).filter((d) => d.status === 'regular').map((d) => d.id as string);
  if (sessao.did && !ativos.includes(sessao.did)) return null;

  return { matricula: titular.matricula as string, dependentes: ativos };
}

export async function gerarUploadUrl(
  admin: SupabaseClient,
  sessao: Sessao,
  token: string,
  p: {
    finalidade: Finalidade;
    nome_arquivo: string;
    content_type: string;
    tamanho: number;
    lote?: string;
    grupo?: string;
    alvo_tipo?: AlvoTipo;
    alvo_id?: string;
  },
): Promise<Resposta> {
  const ctx = await contexto(admin, sessao, token);
  if (!ctx) return erro(401, 'Sessão expirada');

  if (!perfilPodeEnviar(p.finalidade, !!sessao.did)) {
    await auditar(admin, 'portal_upload_negado', sessao, { finalidade: p.finalidade, motivo: 'perfil' });
    return erro(403, 'Operação não permitida para este perfil.');
  }

  const arquivo = validarArquivo(p.finalidade, p.content_type, p.tamanho);
  if (arquivo.ok === false) return erro(400, arquivo.erro);

  const ehMidia = p.finalidade === 'foto' || p.finalidade === 'assinatura';
  if (ehMidia) {
    if (!p.alvo_tipo || !p.alvo_id) return erro(400, 'Requisição inválida');
    if (!alvoPermitido(sessao, p.alvo_tipo, p.alvo_id, ctx.dependentes)) {
      await auditar(admin, 'portal_upload_negado', sessao, { finalidade: p.finalidade, motivo: 'alvo', alvo_id: p.alvo_id });
      return erro(403, 'Não autorizado');
    }
  }

  const regra = REGRAS[p.finalidade];
  const path = montarCaminho({
    finalidade: p.finalidade,
    matricula: ctx.matricula,
    ext: arquivo.ext,
    nomeArquivo: p.nome_arquivo,
    lote: ehMidia ? String(Date.now()) : p.lote || String(Date.now()),
    grupo: p.grupo || 'geral',
    unico: crypto.randomUUID().slice(0, 8),
    alvoTipo: p.alvo_tipo,
    alvoId: p.alvo_id,
  });

  // Sem upsert: um arquivo existente nunca é sobrescrito por este link.
  const { data, error } = await admin.storage.from(regra.bucket).createSignedUploadUrl(path);
  if (error || !data) {
    console.error('upload_url:', error?.message);
    return erro(400, 'Não foi possível preparar o envio.');
  }

  await auditar(admin, 'portal_upload_autorizado', sessao, {
    finalidade: p.finalidade,
    bucket: regra.bucket,
    path,
    tamanho: p.tamanho,
    content_type: p.content_type,
  });
  return { status: 200, body: { bucket: regra.bucket, path: data.path, upload_token: data.token } };
}

const caminhoDaUrl = (url?: string | null) => {
  const m = (url || '').split('?')[0].match(/\/profile-photos\/(.+)$/);
  return m ? decodeURIComponent(m[1]) : null;
};

export async function confirmarMidia(
  admin: SupabaseClient,
  sessao: Sessao,
  token: string,
  p: { finalidade: 'foto' | 'assinatura'; alvo_tipo: AlvoTipo; alvo_id: string; path: string },
): Promise<Resposta> {
  const ctx = await contexto(admin, sessao, token);
  if (!ctx) return erro(401, 'Sessão expirada');

  if (
    !alvoPermitido(sessao, p.alvo_tipo, p.alvo_id, ctx.dependentes) ||
    !caminhoMidiaValido(p.finalidade, p.alvo_tipo, p.alvo_id, p.path)
  ) {
    await auditar(admin, 'portal_midia_negada', sessao, { finalidade: p.finalidade, alvo_id: p.alvo_id });
    return erro(403, 'Não autorizado');
  }

  const bucket = admin.storage.from('profile-photos');
  const { data: blob, error: eDown } = await bucket.download(p.path);
  if (eDown || !blob) return erro(400, 'Arquivo não encontrado.');

  const bytes = new Uint8Array(await blob.arrayBuffer());
  const ext = p.path.split('.').pop() || '';
  if (bytes.length > REGRAS[p.finalidade].maxBytes || !conteudoConfere(bytes, ext)) {
    await bucket.remove([p.path]);
    await auditar(admin, 'portal_midia_rejeitada', sessao, { finalidade: p.finalidade, path: p.path, tamanho: bytes.length });
    return erro(400, 'Arquivo inválido. Envie uma imagem JPG, PNG ou WEBP dentro do limite.');
  }

  const tabela = p.alvo_tipo === 'associado' ? 'associados' : 'dependentes';
  const coluna = p.finalidade === 'foto' ? 'foto_url' : 'assinatura_url';
  const { data: atual } = await admin.from(tabela).select(coluna).eq('id', p.alvo_id).maybeSingle();
  const anterior = caminhoDaUrl((atual as Record<string, string | null> | null)?.[coluna]);

  const url = bucket.getPublicUrl(p.path).data.publicUrl;
  const { error: eUpd } = await admin.from(tabela).update({ [coluna]: url }).eq('id', p.alvo_id);
  if (eUpd) {
    console.error('midia_confirmar:', eUpd.message);
    return erro(400, 'Não foi possível salvar.');
  }

  // Remove apenas a versão anterior do mesmo dono e da mesma finalidade.
  const prefixo = prefixoMidia(p.finalidade, p.alvo_tipo, p.alvo_id);
  if (anterior && anterior !== p.path && (anterior.startsWith(`${prefixo}.`) || anterior.startsWith(`${prefixo}-`))) {
    await bucket.remove([anterior]);
  }

  await auditar(admin, 'portal_midia_atualizada', sessao, {
    finalidade: p.finalidade,
    alvo_tipo: p.alvo_tipo,
    alvo_id: p.alvo_id,
    path: p.path,
  });
  return { status: 200, body: { ok: true, url } };
}

const CARGOS: Record<string, string> = {
  presidente: 'Presidente',
  vice_presidente: 'Vice-Presidente',
  superintendente_saude: 'Superintendente de Promoção da Saúde',
};

/** Só o signatário ativo da carteirinha sai daqui; o restante da configuração fica interno. */
export async function carteirinhaConfig(admin: SupabaseClient, sessao: Sessao, token: string): Promise<Resposta> {
  const ctx = await contexto(admin, sessao, token);
  if (!ctx) return erro(401, 'Sessão expirada');

  const { data } = await admin.from('sistema_config').select('chave, valor');
  const map = Object.fromEntries((data || []).map((r) => [r.chave as string, r.valor as string | null]));
  const ativo = map.signatario_ativo || 'presidente';
  const legado = ativo === 'presidente';
  return {
    status: 200,
    body: {
      url: map[`signatario_${ativo}_url`] || (legado ? map.assinatura_presidente_url : null) || null,
      nome: map[`signatario_${ativo}_nome`] || (legado ? map.nome_presidente : null) || null,
      cargo: map[`signatario_${ativo}_cargo`] || CARGOS[ativo] || 'Presidente',
    },
  };
}
