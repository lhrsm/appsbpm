import { describe, expect, it } from 'vitest';
import {
  alvoPermitido,
  caminhoMidiaValido,
  conteudoConfere,
  montarCaminho,
  perfilPodeEnviar,
  validarArquivo,
} from '../../supabase/functions/portal-associado/midiaRegras';

const TITULAR = { aid: 'titular-1', did: null };
const DEPENDENTE = { aid: 'titular-1', did: 'dep-1' };

describe('regras de envio do portal', () => {
  it('dependente não solicita inclusão de dependentes, titular sim', () => {
    expect(perfilPodeEnviar('dependente', true)).toBe(false);
    expect(perfilPodeEnviar('dependente', false)).toBe(true);
    expect(perfilPodeEnviar('foto', true)).toBe(true);
  });

  it('recusa tipo não permitido e arquivo acima do limite', () => {
    expect(validarArquivo('dependente', 'application/x-msdownload', 1000).ok).toBe(false);
    expect(validarArquivo('foto', 'application/pdf', 1000).ok).toBe(false);
    expect(validarArquivo('dependente', 'application/pdf', 10 * 1024 * 1024 + 1).ok).toBe(false);
    expect(validarArquivo('foto', 'image/jpeg', 5 * 1024 * 1024 + 1).ok).toBe(false);
    expect(validarArquivo('assinatura', 'image/png', 2 * 1024 * 1024 + 1).ok).toBe(false);
    expect(validarArquivo('dependente', 'application/pdf', 10 * 1024 * 1024)).toEqual({ ok: true, ext: 'pdf' });
  });

  it('dependente só altera a própria foto; titular altera a sua e a dos seus dependentes', () => {
    expect(alvoPermitido(DEPENDENTE, 'dependente', 'dep-1', ['dep-1', 'dep-2'])).toBe(true);
    expect(alvoPermitido(DEPENDENTE, 'dependente', 'dep-2', ['dep-1', 'dep-2'])).toBe(false);
    expect(alvoPermitido(DEPENDENTE, 'associado', 'titular-1', ['dep-1'])).toBe(false);
    expect(alvoPermitido(TITULAR, 'associado', 'titular-1', ['dep-1'])).toBe(true);
    expect(alvoPermitido(TITULAR, 'associado', 'titular-2', ['dep-1'])).toBe(false);
    expect(alvoPermitido(TITULAR, 'dependente', 'dep-9', ['dep-1'])).toBe(false);
  });

  it('o caminho vem da sessão e ignora pastas no nome do arquivo', () => {
    const path = montarCaminho({
      finalidade: 'dependente',
      matricula: '000123456',
      ext: 'pdf',
      nomeArquivo: '../../outro/rg.pdf',
      lote: '1700000000000',
      grupo: 'dep-1',
      unico: 'abcd1234',
    });
    expect(path).toBe('solicitacoes/000123456/1700000000000/dep-1/abcd1234-_outro_rg.pdf');
  });

  it('confirmação só aceita o caminho do próprio alvo', () => {
    expect(caminhoMidiaValido('foto', 'associado', 'a1', 'associados/associado-a1-1700000000000.jpg')).toBe(true);
    expect(caminhoMidiaValido('foto', 'associado', 'a1', 'associados/associado-a2-1700000000000.jpg')).toBe(false);
    expect(caminhoMidiaValido('foto', 'associado', 'a1', 'associados/associado-a1-1700000000000.jpg/../x')).toBe(false);
    expect(caminhoMidiaValido('assinatura', 'dependente', 'd1', 'assinaturas/dependente-d1-1700000000000.png')).toBe(true);
    expect(caminhoMidiaValido('assinatura', 'dependente', 'd1', 'clinicas/logo.png')).toBe(false);
  });

  it('confere o conteúdo real do arquivo', () => {
    expect(conteudoConfere(new Uint8Array([0xff, 0xd8, 0xff, 0xe0]), 'jpg')).toBe(true);
    expect(conteudoConfere(new TextEncoder().encode('<script>alert(1)</script>'), 'jpg')).toBe(false);
    expect(conteudoConfere(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), 'png')).toBe(true);
    expect(conteudoConfere(new Uint8Array([0xff, 0xd8, 0xff]), 'png')).toBe(false);
  });
});
