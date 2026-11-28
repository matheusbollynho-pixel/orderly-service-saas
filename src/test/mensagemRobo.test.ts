import { describe, expect, it } from 'vitest';
import { pareceMensagemAutomatica, repeticaoDeRobo } from '../../supabase/functions/_shared/mensagemRobo';

// Textos reais que robôs de outras empresas mandaram no WhatsApp das lojas (o Max respondia e virava conversa de robô)
const ROBOS = [
  'Olá! Nosso atendimento está fora do horário de funcionamento (segunda a sexta, das 08h às 18h). Sua mensagem foi recebida e está na fila de atendimento.',
  'Olá! Este canal é automático e não interativo.\nPara mais informações, acesse nosso site ou ligue para *144.',
  'Olá! 👋 Este número é oficial da meutudo e usado exclusivamente para nossas comunicações com você.',
  'Vamos começar!\n\nSe você for pessoa física, *digite o seu CPF*.\n\nSe for pessoa jurídica, *digite o seu CNPJ*.',
  'Estamos fora do horário de atendimento. Em breve retornaremos o seu contato.',
  'Esta é uma mensagem automática, não responda.',
];

// Mensagens de cliente de verdade: o Max tem que responder
const GENTE = [
  'Bom dia, minha moto tá pronta?',
  'Vocês abrem fora do horário? Preciso deixar a moto às 19h',
  'Qual o horário de funcionamento de vocês no sábado?',
  'meu cpf é 123.456.789-09',
  'Recebi a mensagem, obrigado!',
  'Tem kit relação da CG 160?',
];

describe('mensagem de robô', () => {
  it('reconhece as respostas automáticas reais', () => {
    for (const t of ROBOS) expect(pareceMensagemAutomatica(t), t).toBe(true);
  });
  it('não confunde cliente de verdade', () => {
    for (const t of GENTE) expect(pareceMensagemAutomatica(t), t).toBe(false);
  });
  it('mesmo texto longo de novo = robô; curto repetido ("ok", "bom dia") = gente', () => {
    const hist = [
      { role: 'user', text: 'Te enviei uma mensagem para confirmar se você reconhece as compras registradas em seu cadastro.' },
      { role: 'assistant', text: 'Oi! Sou o Max...' },
      { role: 'user', text: 'ok' },
    ];
    expect(repeticaoDeRobo('Te enviei uma mensagem  para confirmar se você reconhece as compras registradas em seu cadastro.', hist)).toBe(true);
    expect(repeticaoDeRobo('ok', hist)).toBe(false);
    expect(repeticaoDeRobo('Quero saber o valor da revisão completa da minha Fan 160, por favor', hist)).toBe(false);
    expect(repeticaoDeRobo('qualquer coisa longa o bastante para passar do limite de quarenta letras', null)).toBe(false);
  });
});
