import { useEffect, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import type { User } from '@supabase/supabase-js';

export type MemberPermissions = {
  nova_os: boolean;
  express: boolean;
  orders: boolean;
  agenda: boolean;
  quadro: boolean;
  caixa: boolean;
  balcao: boolean;
  relatorios: boolean;
  boletos: boolean;
  fiados: boolean;
  estoque: boolean;
  equipe: boolean;
  pos_venda: boolean;
  satisfacao: boolean;
  clientes: boolean;
  /** Ação: apagar ou mudar descrição/quantidade/valor de item da OS (o banco também confere) */
  editar_itens_os: boolean;
  excluir_os: boolean;
  dar_desconto: boolean;
  /** Estornar no caixa, apagar/alterar pagamento da OS, cancelar nota finalizada, cancelar vale */
  estornar: boolean;
  /** Movimentacao 'ajuste' e saldo digitado no cadastro do produto */
  ajustar_estoque: boolean;
  /** Pagar salário/comissão da equipe e desfazer pagamento */
  pagar_equipe: boolean;
  /** Abrir e fechar o caixa (conferência da gaveta) */
  abrir_fechar_caixa: boolean;
  /** Liberar cliente para fiado e mudar o limite (ausente = NÃO pode; só o dono ou quem tiver marcado) */
  aprovar_fiado?: boolean;
  /** Ações de gerente (ausente = NÃO pode; só o dono ou quem tiver marcado) */
  salario_comissao?: boolean;
  tipos_cliente?: boolean;
  inutilizar_nota?: boolean;
};

export function useAuth() {
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    supabase.auth.getSession().then(({ data: { session } }) => {
      setUser(session?.user ?? null);
      setLoading(false);
    }).catch(() => {
      setLoading(false);
    });

    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, session) => {
      setUser(session?.user ?? null);
      setLoading(false);
    });

    return () => subscription?.unsubscribe();
  }, []);

  const isAdmin = !!user;

  const signOut = async () => {
    await supabase.auth.signOut();
  };

  return {
    user,
    loading,
    isAdmin,
    signOut,
  };
}
