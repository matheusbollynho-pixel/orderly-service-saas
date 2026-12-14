import { Toaster } from "@/components/ui/toaster";
import { Toaster as Sonner } from "@/components/ui/sonner";
import { ConfirmacaoHost } from "@/components/v2/Confirmacao";
import { ConferenciaFiscalHost } from "@/components/fiscal/ConferirItensFiscais";
import { TooltipProvider } from "@/components/ui/tooltip";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { BrowserRouter, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { ErrorBoundary } from "@/components/ErrorBoundary";
import { ThemeProvider } from "@/hooks/useTheme";
import Index from "./pages/Index";
import NotFound from "./pages/NotFound";
import { LoginPage } from "./pages/LoginPage";
import AfterSalesPage from "./pages/AfterSalesPage";
import { CashFlowPage } from "./pages/CashFlowPage";
import PublicSatisfactionPage from "./pages/PublicSatisfactionPage";
import CotarLinkPage from "./pages/CotarLinkPage";
import PublicStoreSatisfactionPage from "./pages/PublicStoreSatisfactionPage";
import PublicSatisfactionFeedPage from "./pages/PublicSatisfactionFeedPage";
import { PrintOrderPage } from "./pages/PrintOrderPage";
import ConfigToolsPage from "./pages/ConfigToolsPage";
import CollaboratorsPage from "./pages/CollaboratorsPage";
import SuperAdminPage from "./pages/SuperAdminPage";
import OnboardingPage from "./pages/OnboardingPage";
import MinhaContaPage from "./pages/MinhaContaPage";
import ContadorPage from "./pages/ContadorPage";
import { useAuth } from "./hooks/useAuth";
import { StoreProvider, useStore } from "./contexts/StoreContext";
import { PaymentAlertModal } from "./components/PaymentAlertModal";
import { INITIAL_URL_HASH, INITIAL_URL_SEARCH } from "./integrations/supabase/client";
import { useEffect, useState } from "react";
import { cleanupOldPhotos } from "./lib/photoService";
import { useLocalSync } from "./hooks/useLocalSync";
import { useRealtimeSync } from "./hooks/useRealtimeSync";
import { useStoreSettings } from "./hooks/useStoreSettings";
import { WhatsappAvisoQueda } from "@/components/WhatsappAvisoQueda";

console.log('📦 App.tsx importado');

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: true, // Sincroniza ao voltar para a aba
      staleTime: 2 * 60 * 1000, // 2 minutos - balanceado para sync
      gcTime: 10 * 60 * 1000, // 10 minutos - mantém cache em memória
    },
  },
});

function AppRoutes() {
  const location = useLocation();
  const isPublicSatisfaction = location.pathname.startsWith('/avaliar/');
  const isPublicFeed = location.pathname.startsWith('/avaliacoes/');
  const isPublicCotacao = location.pathname.startsWith('/cotar/');

  if (isPublicCotacao) {
    // Link de cotação que o representante abre sem login
    return (
      <Routes>
        <Route path="/cotar/:token" element={<CotarLinkPage />} />
      </Routes>
    );
  }

  if (isPublicFeed) {
    return (
      <Routes>
        <Route path="/avaliacoes/feed" element={<PublicSatisfactionFeedPage />} />
      </Routes>
    );
  }

  if (isPublicSatisfaction) {
    // IMPORTANTE: A rota mais específica (/loja) DEVE vir ANTES da genérica (/:token)
    // para evitar que :token faça match com a palavra "loja"
    return (
      <Routes>
        <Route path="/avaliar/loja" element={<PublicStoreSatisfactionPage />} />
        <Route path="/avaliar/:token" element={<PublicSatisfactionPage />} />
      </Routes>
    );
  }

  return (
    <>
      <AuthenticatedApp />
    </>
  );
}

function AuthenticatedApp() {
  const { user, loading } = useAuth();
  const location = useLocation();

  // Usa hash capturado antes do SDK processar
  const [isInvite] = useState(() =>
    INITIAL_URL_HASH.includes('type=invite') || INITIAL_URL_SEARCH.includes('type=invite') ||
    INITIAL_URL_HASH.includes('type=recovery') || INITIAL_URL_SEARCH.includes('type=recovery') ||
    (INITIAL_URL_HASH.includes('access_token') && !INITIAL_URL_HASH.includes('type=magiclink'))
  );

  // Limpar fotos antigas uma vez por dia (100+ dias)
  useEffect(() => {
    const lastCleanup = localStorage.getItem('lastPhotoCleanup');
    const today = new Date().toDateString();

    if (lastCleanup !== today) {
      cleanupOldPhotos(100); // Limpar fotos com 100+ dias
      localStorage.setItem('lastPhotoCleanup', today);
    }
  }, []);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center">
        <div className="text-center">
          <div className="animate-spin rounded-full h-12 w-12 border-b-2 border-primary mx-auto mb-4"></div>
          <p className="text-muted-foreground">Carregando...</p>
        </div>
      </div>
    );
  }

  if (!user || isInvite) {
    return <LoginPage />;
  }

  // Área do contador (login próprio, só notas fiscais). Quem também é de uma loja chega por /contador.
  if (location.pathname.startsWith('/contador')) {
    return <ContadorPage />;
  }

  if (location.pathname.startsWith('/super-admin')) {
    return (
      <Routes>
        <Route path="/super-admin" element={<SuperAdminPage />} />
      </Routes>
    );
  }

  return (
    <StoreProvider user={user}>
      <StoreTitle />
      <StoreGuard>
        <WhatsappAvisoQueda />
        <Routes>
          <Route path="/" element={<Index />} />
          <Route path="/config" element={<ConfigToolsPage />} />
          <Route path="/minha-conta" element={<MinhaContaPage />} />
          <Route path="/colaboradores" element={<CollaboratorsPage />} />
          <Route path="/pos-venda" element={<AfterSalesPage />} />
          <Route path="/fluxo-caixa" element={<CashFlowPage />} />
          <Route path="/print/:id" element={<PrintOrderPage />} />
          {/* Entrou pelo endereço /login: depois de logar vai pro início (antes caía no 404) */}
          <Route path="/login" element={<Navigate to="/" replace />} />
          <Route path="*" element={<NotFound />} />
        </Routes>
      </StoreGuard>
    </StoreProvider>
  );
}

function AppContent() {
  // Inicializar sistema de sincronização local (dentro do QueryClientProvider)
  const { status: syncStatus } = useLocalSync();

  useEffect(() => {
    if (syncStatus.isReady) {
      console.log('✅ Sistema de sincronização local ativo');
      console.log('📡 Broadcast Channel:', syncStatus.broadcastChannelActive ? 'Ativo' : 'Inativo');
      console.log('⚙️ Service Worker:', syncStatus.serviceWorkerActive ? 'Ativo' : 'Inativo');
    }
  }, [syncStatus]);

  return <AppRoutes />;
}

// Bloqueia acesso se usuário não tem loja ativa vinculada
function StoreGuard({ children }: { children: React.ReactNode }) {
  const { storeId, loading, onboarded } = useStore();
  const location = useLocation();

  if (!loading && storeId && !onboarded && location.pathname !== '/onboarding') {
    return <OnboardingPage />;
  }

  if (loading) return null;

  // Sem loja: pode ser contador (vê as notas das lojas que liberaram); senão, "Acesso revogado"
  if (!storeId) return <ContadorPage />;

  return (
    <>
      <RealtimeSync storeId={storeId} />
      <PaymentAlertModal />
      {children}
    </>
  );
}

// Tempo real só depois de saber a loja (antes rodava até na tela de login)
function RealtimeSync({ storeId }: { storeId: string }) {
  useRealtimeSync(storeId);
  return null;
}

// Componente interno ao StoreProvider para atualizar o título da página
function StoreTitle() {
  const { settings: storeSettings } = useStoreSettings();
  useEffect(() => {
    if (storeSettings?.company_name) {
      document.title = storeSettings.company_name;
    }
  }, [storeSettings?.company_name]);
  return null;
}

const App = () => {
  console.log('🎨 App renderizando');
  return (
    <ThemeProvider>
      <ErrorBoundary>
        <QueryClientProvider client={queryClient}>
          <TooltipProvider>
            <Toaster />
            <Sonner />
            <ConfirmacaoHost />
            <ConferenciaFiscalHost />
            <BrowserRouter>
              <AppContent />
            </BrowserRouter>
          </TooltipProvider>
        </QueryClientProvider>
      </ErrorBoundary>
    </ThemeProvider>
  );
};

console.log('✅ App definido');

export default App;
