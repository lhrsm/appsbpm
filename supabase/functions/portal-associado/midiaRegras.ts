// Regras puras de envio de arquivos do portal (sem dependências de runtime).
// Usadas pela função protegida `portal-associado` e cobertas por testes em src/.

export type Finalidade = 'dependente' | 'peculio' | 'indicacao' | 'foto' | 'assinatura';
export type AlvoTipo = 'associado' | 'dependente';

const MB = 1024 * 1024;
const DOCS = ['application/pdf', 'image/jpeg', 'image/png'];
const IMAGENS = ['image/jpeg', 'image/png', 'image/webp'];

export const REGRAS: Record<
  Finalidade,
  { bucket: string; maxBytes: number; mimes: string[]; apenasTitular: boolean }
> = {
  dependente: { bucket: 'dependentes-anexos', maxBytes: 10 * MB, mimes: DOCS, apenasTitular: true },
  peculio: { bucket: 'dependentes-anexos', maxBytes: 10 * MB, mimes: [...DOCS, 'image/webp'], apenasTitular: false },
  indicacao: { bucket: 'indicacoes-anexos', maxBytes: 10 * MB, mimes: DOCS, apenasTitular: false },
  foto: { bucket: 'profile-photos', maxBytes: 5 * MB, mimes: IMAGENS, apenasTitular: false },
  assinatura: { bucket: 'profile-photos', maxBytes: 2 * MB, mimes: IMAGENS, apenasTitular: false },
};

const EXT: Record<string, string> = {
  'application/pdf': 'pdf',
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** Dependente não solicita inclusão de dependentes. */
export function perfilPodeEnviar(finalidade: Finalidade, ehDependente: boolean) {
  return !(REGRAS[finalidade].apenasTitular && ehDependente);
}

/** Valida tipo e tamanho declarados; devolve a extensão definida pelo servidor. */
export function validarArquivo(
  finalidade: Finalidade,
  contentType: string,
  tamanho: number,
): { ok: true; ext: string } | { ok: false; erro: string } {
  const regra = REGRAS[finalidade];
  const mime = (contentType || '').toLowerCase().split(';')[0].trim();
  if (!regra.mimes.includes(mime)) return { ok: false, erro: 'Tipo de arquivo não permitido.' };
  if (!Number.isFinite(tamanho) || tamanho <= 0) return { ok: false, erro: 'Arquivo vazio.' };
  if (tamanho > regra.maxBytes) {
    return { ok: false, erro: `Arquivo acima do limite de ${regra.maxBytes / MB} MB.` };
  }
  return { ok: true, ext: EXT[mime] };
}

/**
 * Foto e assinatura: o dependente só altera a si mesmo; o titular altera a si
 * mesmo e aos próprios dependentes (lista vinda do banco, nunca do cliente).
 */
export function alvoPermitido(
  sessao: { aid: string; did: string | null },
  alvoTipo: AlvoTipo,
  alvoId: string,
  idsDependentesDoTitular: string[],
) {
  if (sessao.did) return alvoTipo === 'dependente' && alvoId === sessao.did;
  if (alvoTipo === 'associado') return alvoId === sessao.aid;
  return idsDependentesDoTitular.includes(alvoId);
}

export function prefixoMidia(finalidade: 'foto' | 'assinatura', alvoTipo: AlvoTipo, alvoId: string) {
  return finalidade === 'foto' ? `${alvoTipo}s/${alvoTipo}-${alvoId}` : `assinaturas/${alvoTipo}-${alvoId}`;
}

const nomeSeguro = (nome: string) =>
  (nome || 'arquivo')
    .replace(/\.[^.]*$/, '')
    .normalize('NFD')
    .replace(/[^\w-]+/g, '_')
    .replace(/_+/g, '_')
    .slice(0, 60) || 'arquivo';

/** O caminho é sempre montado no servidor a partir da sessão. */
export function montarCaminho(p: {
  finalidade: Finalidade;
  matricula: string;
  ext: string;
  nomeArquivo: string;
  lote: string;
  grupo: string;
  unico: string;
  alvoTipo?: AlvoTipo;
  alvoId?: string;
}) {
  const mat = p.matricula.replace(/[^\w-]+/g, '_');
  const arquivo = `${p.unico}-${nomeSeguro(p.nomeArquivo)}.${p.ext}`;
  switch (p.finalidade) {
    case 'dependente':
      return `solicitacoes/${mat}/${p.lote}/${p.grupo}/${arquivo}`;
    case 'peculio':
      return `peculio/${mat}/${p.lote}/${arquivo}`;
    case 'indicacao':
      return `${mat}/${p.lote}/${p.grupo}/${arquivo}`;
    default:
      return `${prefixoMidia(p.finalidade, p.alvoTipo!, p.alvoId!)}-${p.lote}.${p.ext}`;
  }
}

/** Na confirmação, o caminho informado precisa ser exatamente o do próprio alvo. */
export function caminhoMidiaValido(
  finalidade: 'foto' | 'assinatura',
  alvoTipo: AlvoTipo,
  alvoId: string,
  path: string,
) {
  const prefixo = prefixoMidia(finalidade, alvoTipo, alvoId);
  if (!path.startsWith(`${prefixo}-`)) return false;
  return /^\d{10,16}\.(jpg|png|webp)$/.test(path.slice(prefixo.length + 1));
}

/** Confere o conteúdo real do arquivo (assinatura binária), não o nome. */
export function conteudoConfere(bytes: Uint8Array, ext: string) {
  const ini = (...v: number[]) => v.every((b, i) => bytes[i] === b);
  if (ext === 'jpg') return ini(0xff, 0xd8, 0xff);
  if (ext === 'png') return ini(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a);
  if (ext === 'webp') {
    return ini(0x52, 0x49, 0x46, 0x46) && bytes[8] === 0x57 && bytes[9] === 0x45 && bytes[10] === 0x42 && bytes[11] === 0x50;
  }
  if (ext === 'pdf') return ini(0x25, 0x50, 0x44, 0x46);
  return false;
}
