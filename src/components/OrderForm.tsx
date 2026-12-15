import { useState, useEffect, useRef } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Label } from '@/components/ui/label';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Checkbox } from '@/components/ui/checkbox';
import { User, MapPin, Phone, Wrench, FileText, ArrowLeft, Truck, AlertCircle, Loader2 } from 'lucide-react';
import { toast } from 'sonner';
import { buscarCep, enderecoEmLinha } from '@/lib/cnpj';
import { ClientSearch } from '@/components/ClientSearch';
import { Client, Motorcycle } from '@/hooks/useClients';
import { getMaintenanceKeywords, findKeywordInText, type MaintenanceKeyword } from '@/services/maintenanceReminderService';
import { useTeamMembers } from '@/hooks/useTeamMembers';
import { useVehicleLabel } from '@/hooks/useVehicleLabel';
import { useStore } from '@/contexts/StoreContext';
import { cpfAceitoNaOS, cpfSemDocumento } from '@/lib/documento';

interface ClientData {
  name: string;
  cpf: string;
  phone: string;
  /** Rua (ou o endereço em texto corrido de cadastros antigos) */
  address: string;
  numero?: string;
  cep?: string;
  complemento?: string;
  bairro?: string;
  cidade?: string;
  uf?: string;
  cidadeIbge?: string;
  apelido?: string;
  instagram?: string;
  autoriza_instagram?: boolean;
  autoriza_lembretes?: boolean;
  birth_date?: string; // YYYY-MM-DD
}

/** Endereço do cadastro do cliente para o formulário: campos separados se tiver; senão o texto antigo vai na Rua. */
function enderecoDoCadastro(c: object) {
  const s = (k: string) => String((c as Record<string, unknown>)[k] ?? '').trim();
  if (s('logradouro')) {
    return { address: s('logradouro'), numero: s('numero'), complemento: s('complemento'), bairro: s('bairro'), cep: s('cep'), cidade: s('cidade'), uf: s('state'), cidadeIbge: s('cidade_ibge') };
  }
  return { address: s('endereco'), numero: '', complemento: '', bairro: '', cep: '', cidade: '', uf: '', cidadeIbge: '' };
}

/**
 * O que gravar: o texto de sempre (OS e cadastro) e, quando veio pelo CEP, os campos separados do cadastro,
 * que a NF-e usa para já abrir preenchida. Sem CEP não grava campos (o texto pode ser um endereço antigo inteiro).
 */
function enderecoParaSalvar(cl: ClientData) {
  const t = (v?: string) => (v ?? '').trim();
  const cep = t(cl.cep).replace(/\D/g, '');
  const rua = t(cl.address);
  const linha = enderecoEmLinha({ logradouro: rua, numero: t(cl.numero), complemento: t(cl.complemento), bairro: t(cl.bairro) });
  const cidadeUf = [t(cl.cidade), t(cl.uf)].filter(Boolean).join('/');
  const temCampos = cep.length === 8 && !!rua && !!t(cl.cidade);
  return {
    endereco_texto: [linha, cidadeUf].filter(Boolean).join(' - '),
    endereco_campos: temCampos ? {
      cep, logradouro: rua, numero: t(cl.numero) || null, complemento: t(cl.complemento) || null, bairro: t(cl.bairro) || null,
      cidade: t(cl.cidade), state: t(cl.uf).toUpperCase() || null, cidade_ibge: t(cl.cidadeIbge) || null,
    } : null,
  };
}

interface MotoData {
  placa: string;
  moto_info: string;
  equipment: string;  // string final exibida/gravada
  model?: string;
  year?: string;
  color?: string;
  km: string;
  tipo?: string; // 'moto' | 'carro' — só usado quando a loja atende carro e moto
}

interface ServicoData {
  descricao_geral: string;
  atendimento_id?: string;
  created_by_staff_id?: string;
  finalized_by_staff_id?: string;
  quem_pega: 'cliente' | 'outro';
  nome_retirada?: string;
  telefone_retirada?: string;
  cpf_retirada?: string;
  adesivo_loja: 'sim' | 'nao';
  o_que_fazer: string;
  entry_date?: string;
}

interface OrderFormData {
  client: ClientData;
  motos: MotoData[];
  servicos: ServicoData;
}

interface OrderFormInitialData {
  client_name?: string;
  client_phone?: string;
  equipment?: string;
  service_description?: string;
  client_id?: string;
}

export function OrderForm({ onSubmit, onCancel, isSubmitting, initialData }: { onSubmit: (data: OrderFormData) => void; onCancel: () => void; isSubmitting?: boolean; initialData?: OrderFormInitialData }) {
  const [activeTab, setActiveTab] = useState<'cliente' | 'motos' | 'servicos'>('cliente');
  const [maintenanceKeywords, setMaintenanceKeywords] = useState<MaintenanceKeyword[]>([]);
  const [detectedKeywords, setDetectedKeywords] = useState<MaintenanceKeyword[]>([]);
  const { members: teamMembers } = useTeamMembers();
  const { VEHICLE_CAP, VEHICLES_CAP } = useVehicleLabel();
  const { vehicleType } = useStore();
  const atendeOsDois = vehicleType === 'ambos';

  const getTodayLocal = () => {
    const now = new Date();
    const local = new Date(now.getTime() - now.getTimezoneOffset() * 60000);
    return local.toISOString().split('T')[0];
  };

  const [formData, setFormData] = useState<OrderFormData>({
    client: { name: initialData?.client_name ?? '', cpf: '', phone: initialData?.client_phone ?? '', address: '', numero: '', apelido: '', instagram: '', autoriza_instagram: false, autoriza_lembretes: true, birth_date: '' },
    motos: [{ placa: '', moto_info: initialData?.equipment ?? '', equipment: initialData?.equipment ?? '', model: '', year: '', color: '', km: '' }],
    servicos: {
      descricao_geral: initialData?.service_description ?? '',
      atendimento_id: '',
      created_by_staff_id: '',
      finalized_by_staff_id: '',
      quem_pega: 'cliente',
      nome_retirada: '',
      telefone_retirada: '',
      cpf_retirada: '',
      adesivo_loja: 'sim',
      o_que_fazer: initialData?.service_description ?? '',
      entry_date: getTodayLocal()
    }
  });

  // Pré-preencher com dados do cliente do banco quando client_id for passado
  const prefillDone = useRef(false);
  useEffect(() => {
    if (!initialData?.client_id || prefillDone.current) return;
    prefillDone.current = true;

    const fetchClient = async () => {
      const [{ data: client }, { data: motos }] = await Promise.all([
        supabase.from('clients').select('*').eq('id', initialData.client_id!).single(),
        supabase.from('motorcycles').select('*').eq('client_id', initialData.client_id!).eq('active', true),
      ]);

      if (!client) return;

      const buildMotoData = (m: typeof motos[0]) => ({
        placa: m.placa ?? '',
        moto_info: `${m.marca} ${m.modelo} ${m.ano ?? ''}`.trim(),
        equipment: `${m.marca} ${m.modelo}${m.ano ? ' ' + m.ano : ''}${m.cor ? ' ' + m.cor : ''}${m.placa ? ' (' + m.placa + ')' : ''}`.trim(),
        model: `${m.marca ?? ''} ${m.modelo ?? ''}`.trim(),
        year: m.ano ? String(m.ano) : '',
        color: m.cor ?? '',
        km: '',
        tipo: (m as { tipo?: string | null }).tipo ?? '',
      });

      const motosData = motos && motos.length > 0
        ? motos.map(buildMotoData)
        : [{ placa: '', moto_info: initialData.equipment ?? '', equipment: initialData.equipment ?? '', model: '', year: '', color: '', km: '' }];

      setFormData(prev => ({
        ...prev,
        client: {
          ...prev.client,
          name: client.name ?? prev.client.name,
          cpf: client.cpf ?? '',
          phone: client.phone ?? prev.client.phone,
          ...enderecoDoCadastro(client),
          apelido: client.apelido ?? '',
          instagram: client.instagram ?? '',
          autoriza_instagram: client.autoriza_instagram ?? false,
          autoriza_lembretes: client.autoriza_lembretes ?? true,
          birth_date: client.birth_date ?? '',
        },
        motos: motosData,
      }));
    };

    fetchClient();
  }, [initialData?.client_id]);

  // Load maintenance keywords on component mount
  useEffect(() => {
    const loadKeywords = async () => {
      const keywords = await getMaintenanceKeywords();
      setMaintenanceKeywords(keywords);
    };
    loadKeywords();
  }, []);

  // Check for keywords in the service description
  useEffect(() => {
    if (maintenanceKeywords.length === 0) return;
    
    const detected: MaintenanceKeyword[] = [];
    const text = formData.servicos.o_que_fazer;
    
    for (const keyword of maintenanceKeywords) {
      if (text.toLowerCase().includes(keyword.keyword.toLowerCase())) {
        if (!detected.find(k => k.id === keyword.id)) {
          detected.push(keyword);
        }
      }
    }
    
    setDetectedKeywords(detected);
  }, [formData.servicos.o_que_fazer, maintenanceKeywords]);

  // Função para preencher o formulário com dados do cliente encontrado
  const handleClientFound = (client: Client, motorcycles: Motorcycle[]) => {
    // Preencher dados do cliente
    setFormData(prev => ({
      ...prev,
      client: {
        name: client.name,
        cpf: client.cpf,
        phone: client.phone || '',
        ...enderecoDoCadastro(client),
        apelido: client.apelido || '',
        instagram: client.instagram || '',
        autoriza_instagram: client.autoriza_instagram || false,
        autoriza_lembretes: client.autoriza_lembretes ?? true,
        birth_date: client.birth_date || ''
      }
    }));

    // Preencher dados das motos se houver
    if (motorcycles.length > 0) {
      const motosFormatadas = motorcycles.map(moto => ({
        placa: moto.placa,
        moto_info: `${moto.marca ?? ''} ${moto.modelo}`.trim(),
        equipment: `${moto.marca ?? ''} ${moto.modelo} ${moto.ano || ''} ${moto.cor || ''}`.trim(),
        model: `${moto.marca ?? ''} ${moto.modelo}`.trim(),
        year: moto.ano?.toString() || '',
        color: moto.cor || '',
        km: '',
        tipo: moto.tipo ?? '',
      }));
      
      setFormData(prev => ({
        ...prev,
        motos: motosFormatadas
      }));
    }
  };



  const formatPlate = (value: string) => {
    const cleaned = (value || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 7);
    return cleaned;
  };

  const buildEquipment = (moto: MotoData) => {
    const parts = [moto.model, moto.year, moto.color].filter(Boolean).join(' ').trim();
    return parts || moto.equipment || '';
  };



  const addMoto = () => {
    setFormData(prev => ({
      ...prev,
      motos: [...prev.motos, { placa: '', moto_info: '', equipment: '', model: '', year: '', color: '', km: '' }]
    }));
  };

  const updateField = (tab: string, index: number, field: string, value: string | boolean) => {
    setFormData(prev => {
      if (tab === 'client') {
        return {
          ...prev,
          client: { ...prev.client, [field]: value }
        };
      } else if (tab === 'motos') {
        const newMotos = [...prev.motos];
        const next = { ...newMotos[index] } as MotoData;

        if (field === 'placa') {
          next.placa = formatPlate(String(value));
        } else if (field === 'model') {
          next.model = String(value);
        } else if (field === 'year') {
          next.year = String(value);
        } else if (field === 'color') {
          next.color = String(value);
        } else if (field === 'equipment') {
          next.equipment = String(value);
        } else if (field === 'km') {
          next.km = String(value);
        } else if (field === 'tipo') {
          next.tipo = String(value);
        }

        if (['model', 'year', 'color'].includes(field)) {
          next.equipment = buildEquipment(next);
        }

        newMotos[index] = next;
        return { ...prev, motos: newMotos };
      } else {
        return {
          ...prev,
          servicos: { ...prev.servicos, [field]: value }
        };
      }
    });
  };

  // CEP com 8 números: preenche rua, bairro, cidade e UF (ViaCEP) e leva o cursor para o Número.
  // CEP de cidade pequena vem sem rua e bairro: aí fica o que já estava digitado.
  const numeroRef = useRef<HTMLInputElement>(null);
  const [buscandoCep, setBuscandoCep] = useState(false);
  const mudarCep = async (v: string) => {
    updateField('client', 0, 'cep', v);
    const c = v.replace(/\D/g, '');
    if (c.length !== 8) return;
    setBuscandoCep(true);
    const r = await buscarCep(c);
    setBuscandoCep(false);
    if (!r) { toast.error('Não achei esse CEP (ou a consulta está fora do ar). Preencha o endereço à mão.'); return; }
    setFormData(prev => (prev.client.cep ?? '').replace(/\D/g, '') !== c ? prev : ({
      ...prev,
      client: {
        ...prev.client,
        address: r.logradouro || prev.client.address, bairro: r.bairro || prev.client.bairro,
        cidade: r.cidade || prev.client.cidade, uf: r.uf || prev.client.uf, cidadeIbge: r.cidadeIbge || prev.client.cidadeIbge,
      },
    }));
    if (!formData.client.numero?.trim()) numeroRef.current?.focus();
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    console.log('📋 Formulário enviado:', formData);
    onSubmit({ ...formData, client: { ...formData.client, ...enderecoParaSalvar(formData.client) } });
  };

  const isValid =
    formData.client.name &&
    cpfAceitoNaOS(formData.client.cpf) &&
    (teamMembers.length === 0 || !!formData.servicos.atendimento_id) &&
    formData.motos.every(m => m.placa && (!atendeOsDois || m.tipo));

  return (
    <form onSubmit={handleSubmit} className="space-y-5 max-w-4xl mx-auto p-6">
      <div className="flex items-center gap-3 pb-4 border-b border-border/50">
        <Button type="button" variant="ghost" size="icon" onClick={onCancel}>
          <ArrowLeft className="h-5 w-5" />
        </Button>
        <h2 className="text-2xl font-bold bg-gradient-to-r from-[#C1272D] to-red-600 bg-clip-text text-transparent">
          Nova OS - SpeedSeek OS
        </h2>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab}>
        <TabsList className="grid w-full grid-cols-3 bg-muted/30 p-1 rounded-xl border border-border/30">
          <TabsTrigger value="cliente" className="data-[state=active]:bg-muted/50 data-[state=active]:border-border/50 data-[state=active]:border rounded-lg">Cliente</TabsTrigger>
          <TabsTrigger value="motos" className="data-[state=active]:bg-muted/50 data-[state=active]:border-border/50 data-[state=active]:border rounded-lg">{VEHICLES_CAP}</TabsTrigger>
          <TabsTrigger value="servicos" className="data-[state=active]:bg-muted/50 data-[state=active]:border-border/50 data-[state=active]:border rounded-lg">Serviços</TabsTrigger>
        </TabsList>

        {/* ABA CLIENTE */}
        <TabsContent value="cliente" className="space-y-4 pt-4">
          {/* Campo de busca de cliente */}
          <ClientSearch onClientFound={handleClientFound} />

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label className="flex items-center gap-2 font-semibold"><User className="h-4 w-4" /> Nome *</Label>
              <Input placeholder="João Silva" value={formData.client.name} onChange={(e) => updateField('client', 0, 'name', e.target.value)} className="h-12" />
            </div>
            <div className="space-y-2">
              <Label className="font-semibold">CPF *</Label>
              <Input placeholder="000.000.000-00" value={formData.client.cpf} onChange={(e) => updateField('client', 0, 'cpf', e.target.value)} className="h-12" />
              {cpfSemDocumento(formData.client.cpf) ? (
                <p className="text-xs text-muted-foreground">Cliente sem documento: a nota sai sem CPF e não dá para cobrar pelo Asaas.</p>
              ) : formData.client.cpf.trim() && !cpfAceitoNaOS(formData.client.cpf) ? (
                <p className="text-xs text-destructive">CPF inválido. Confira os números.</p>
              ) : null}
              {!cpfAceitoNaOS(formData.client.cpf) && (
                <button
                  type="button"
                  className="text-xs text-primary underline"
                  onClick={() => updateField('client', 0, 'cpf', '000.000.000-00')}
                >
                  Cliente sem documento? Usar 000.000.000-00
                </button>
              )}
            </div>
            <div className="space-y-2">
              <Label className="flex items-center gap-2 font-semibold"><Phone className="h-4 w-4" /> Telefone</Label>
              <Input placeholder="(11) 99999-9999" value={formData.client.phone} onChange={(e) => updateField('client', 0, 'phone', e.target.value)} className="h-12" />
            </div>
            <div className="space-y-2">
              <Label className="font-semibold">Apelido (opcional)</Label>
              <Input placeholder="Como o cliente prefere ser chamado" value={formData.client.apelido} onChange={(e) => updateField('client', 0, 'apelido', e.target.value)} className="h-12" />
            </div>
            <div className="space-y-2">
              <Label className="font-semibold">Data de Nascimento (opcional)</Label>
              <Input
                type="text"
                inputMode="numeric"
                placeholder="DD/MM/AAAA"
                value={formData.client.birth_date
                  ? (() => {
                      const [y, m, d] = (formData.client.birth_date || '').split('-');
                      return y && m && d ? `${d}/${m}/${y}` : formData.client.birth_date;
                    })()
                  : ''}
                onChange={(e) => {
                  const digits = e.target.value.replace(/\D/g, '').slice(0, 8);
                  let masked = digits;
                  if (digits.length > 4) masked = `${digits.slice(0,2)}/${digits.slice(2,4)}/${digits.slice(4)}`;
                  else if (digits.length > 2) masked = `${digits.slice(0,2)}/${digits.slice(2)}`;
                  // Atualiza display e converte para YYYY-MM-DD quando completo
                  if (digits.length === 8) {
                    const iso = `${digits.slice(4)}-${digits.slice(2,4)}-${digits.slice(0,2)}`;
                    updateField('client', 0, 'birth_date', iso);
                  } else {
                    updateField('client', 0, 'birth_date', masked);
                  }
                }}
                className="h-12 bg-muted/50 border-border/50 text-foreground"
              />
            </div>
            <div className="space-y-2">
              <Label className="font-semibold">Instagram (opcional)</Label>
              <Input placeholder="@usuario" value={formData.client.instagram} onChange={(e) => updateField('client', 0, 'instagram', e.target.value)} className="h-12" />
              <div className="flex items-center gap-2 mt-2">
                <Checkbox 
                  id="autoriza_instagram" 
                  checked={formData.client.autoriza_instagram}
                  onCheckedChange={(checked) => updateField('client', 0, 'autoriza_instagram', checked as boolean)}
                />
                <Label htmlFor="autoriza_instagram" className="text-sm font-normal cursor-pointer">
                  Autoriza criar conteúdo para Instagram e marcar o cliente
                </Label>
              </div>
              <div className="flex items-center gap-2 mt-2">
                <Checkbox 
                  id="autoriza_lembretes" 
                  checked={formData.client.autoriza_lembretes}
                  onCheckedChange={(checked) => updateField('client', 0, 'autoriza_lembretes', checked as boolean)}
                />
                <Label htmlFor="autoriza_lembretes" className="text-sm font-normal cursor-pointer">
                  Autoriza receber lembretes de manutenção
                </Label>
              </div>
            </div>

            <div className="space-y-2 md:col-span-2">
              <Label className="flex items-center gap-2 font-semibold"><MapPin className="h-4 w-4" /> Endereço</Label>
              <div className="grid grid-cols-6 gap-2">
                <div className="relative col-span-2">
                  <Input placeholder="CEP" inputMode="numeric" value={formData.client.cep ?? ''} onChange={(e) => mudarCep(e.target.value)} className="h-12" aria-label="CEP" />
                  {buscandoCep && <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />}
                </div>
                <Input placeholder="Rua" value={formData.client.address} onChange={(e) => updateField('client', 0, 'address', e.target.value)} className="col-span-4 h-12" aria-label="Rua" />
                <Input ref={numeroRef} placeholder="Número" value={formData.client.numero ?? ''} onChange={(e) => updateField('client', 0, 'numero', e.target.value)} className="col-span-2 h-12" aria-label="Número" />
                <Input placeholder="Complemento (opcional)" value={formData.client.complemento ?? ''} onChange={(e) => updateField('client', 0, 'complemento', e.target.value)} className="col-span-4 h-12" aria-label="Complemento" />
                <Input placeholder="Bairro" value={formData.client.bairro ?? ''} onChange={(e) => updateField('client', 0, 'bairro', e.target.value)} className="col-span-3 h-12" aria-label="Bairro" />
                <Input placeholder="Cidade" value={formData.client.cidade ?? ''} onChange={(e) => { updateField('client', 0, 'cidade', e.target.value); updateField('client', 0, 'cidadeIbge', ''); }} className="col-span-2 h-12" aria-label="Cidade" />
                <Input placeholder="UF" maxLength={2} value={formData.client.uf ?? ''} onChange={(e) => updateField('client', 0, 'uf', e.target.value.toUpperCase())} className="col-span-1 h-12 px-2 text-center" aria-label="UF" />
              </div>
              <p className="text-xs text-muted-foreground">Digite o CEP que rua, bairro e cidade vêm sozinhos. Com o endereço completo, a NF-e deste cliente já sai preenchida.</p>
            </div>
          </div>
        </TabsContent>

        {/* ABA MOTOS */}
        <TabsContent value="motos" className="space-y-4 pt-4">
          {formData.motos.map((moto, index) => (
            <div key={index} className="border rounded-xl p-6 space-y-4 bg-card shadow-sm">
              <div className="flex justify-between items-center">
                <h3 className="text-xl font-semibold">{VEHICLE_CAP} {index + 1}</h3>
                {formData.motos.length > 1 && <Button type="button" variant="ghost" size="sm" onClick={() => {
                  const newMotos = formData.motos.filter((_, i) => i !== index);
                  setFormData({ ...formData, motos: newMotos.length ? newMotos : [formData.motos[0]] });
                }}>Remover</Button>}
              </div>

              {atendeOsDois && (
                <div className="space-y-2">
                  <Label className="font-semibold">Tipo *</Label>
                  <div className="grid grid-cols-2 gap-3">
                    {(['moto', 'carro'] as const).map(t => (
                      <Button
                        key={t}
                        type="button"
                        variant={moto.tipo === t ? 'default' : 'outline'}
                        className="h-12"
                        onClick={() => updateField('motos', index, 'tipo', t)}
                      >
                        {t === 'moto' ? 'Moto' : 'Carro'}
                      </Button>
                    ))}
                  </div>
                  {!moto.tipo && <p className="text-xs text-muted-foreground">Escolha o tipo: o checklist da OS muda para carro ou moto.</p>}
                </div>
              )}

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-2">
                  <Label className="font-semibold">Modelo</Label>
                  <Input placeholder={VEHICLE_CAP === 'Carro' ? 'Fiat Uno 1.0' : 'Honda CG 160'} value={moto.model || ''} onChange={(e) => updateField('motos', index, 'model', e.target.value)} spellCheck lang="pt-BR" className="h-12" />
                </div>
                <div className="grid grid-cols-2 gap-3">
                  <div className="space-y-2">
                    <Label className="font-semibold">Ano</Label>
                    <Input placeholder="2024" value={moto.year || ''} onChange={(e) => updateField('motos', index, 'year', e.target.value)} className="h-12" />
                  </div>
                  <div className="space-y-2">
                    <Label className="font-semibold">Cor</Label>
                    <Input placeholder="Preta" value={moto.color || ''} onChange={(e) => updateField('motos', index, 'color', e.target.value)} spellCheck lang="pt-BR" className="h-12" />
                  </div>
                </div>
                <div className="space-y-2">
                  <Label className="font-semibold">Placa *</Label>
                  <Input
                    placeholder="ABC1D23"
                    value={moto.placa}
                    onChange={(e) => updateField('motos', index, 'placa', e.target.value)}
                    className="h-12"
                  />
                </div>
                <div className="space-y-2">
                  <Label>Km</Label>
                  <Input placeholder="25.000 km" value={moto.km} onChange={(e) => updateField('motos', index, 'km', e.target.value)} className="h-12" />
                </div>
              </div>

              {moto.moto_info && (
                <div className="p-3 bg-blue-50 border border-blue-200 rounded-lg">
                  <Label className="font-medium text-blue-800">ℹ️ Informações d{VEHICLE_CAP === 'Moto' ? 'a moto' : 'o ' + VEHICLE_CAP.toLowerCase()}:</Label>
                  <div className="mt-1 font-semibold text-blue-900">{moto.moto_info}</div>
                </div>
              )}
            </div>
          ))}
          <Button type="button" variant="outline" onClick={addMoto} className="w-full h-12 border-2 text-lg">
            + {VEHICLE_CAP === 'Moto' ? 'Nova Moto' : `Novo ${VEHICLE_CAP}`}
          </Button>
        </TabsContent>

        {/* NOVA ABA SERVIÇOS */}
        <TabsContent value="servicos" className="space-y-4 pt-4">
          <div className="space-y-6">
            {/* Datas de Entrada */}
            <div className="p-4 glass-card-elevated border border-border/50 rounded-lg">
              <div className="space-y-2">
                <Label className="font-semibold">📅 Data de Entrada *</Label>
                <Input
                  type="date"
                  value={formData.servicos.entry_date || ''}
                  onChange={(e) => updateField('servicos', 0, 'entry_date', e.target.value)}
                  className="h-12 bg-muted/50 border-border/50 text-foreground"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
              <div className="space-y-3">
                <Label className="flex items-center gap-2 font-semibold">
                  <Truck className="h-5 w-5" /> Quem vai pegar {VEHICLE_CAP === 'Moto' ? 'a moto' : 'o ' + VEHICLE_CAP.toLowerCase()}?
                </Label>
                <Select value={formData.servicos.quem_pega} onValueChange={(v) => updateField('servicos', 0, 'quem_pega', v)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="cliente">🟢 Cliente</SelectItem>
                    <SelectItem value="outro">🔴 Outra pessoa</SelectItem>
                  </SelectContent>
                </Select>

                {formData.servicos.quem_pega === 'outro' && (
                  <div className="space-y-3 pt-2 border-t pt-4">
                    <div>
                      <Label className="font-medium">Nome da pessoa</Label>
                      <Input
                        placeholder="Nome completo de quem retira"
                        value={formData.servicos.nome_retirada || ''}
                        onChange={(e) => updateField('servicos', 0, 'nome_retirada', e.target.value)}
                      />
                    </div>
                    <div>
                      <Label className="font-medium">Telefone (opcional)</Label>
                      <Input
                        placeholder="(XX) XXXXX-XXXX"
                        value={formData.servicos.telefone_retirada || ''}
                        onChange={(e) => updateField('servicos', 0, 'telefone_retirada', e.target.value)}
                      />
                    </div>
                    <div>
                      <Label className="font-medium">CPF (opcional)</Label>
                      <Input
                        placeholder="XXX.XXX.XXX-XX"
                        value={formData.servicos.cpf_retirada || ''}
                        onChange={(e) => updateField('servicos', 0, 'cpf_retirada', e.target.value)}
                      />
                    </div>
                  </div>
                )}
              </div>

              <div className="space-y-3">
                <Label className="flex items-center gap-2 font-semibold">
                  <User className="h-5 w-5" /> Quem está criando essa OS?
                </Label>
                <Select value={formData.servicos.atendimento_id || ''} onValueChange={(v) => updateField('servicos', 0, 'atendimento_id', v)}>
                  <SelectTrigger>
                    <SelectValue placeholder="Selecione o responsável" />
                  </SelectTrigger>
                  <SelectContent>
                    {teamMembers.map((member) => (
                      <SelectItem key={member.id} value={member.id}>
                        {member.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {teamMembers.length === 0 && (
                  <p className="text-xs text-amber-700">Nenhum atendente cadastrado. Cadastre em banco para habilitar ranking de atendimento.</p>
                )}

                <Label className="flex items-center gap-2 font-semibold">
                  Adesivo da Oficina?
                </Label>
                <Select value={formData.servicos.adesivo_loja} onValueChange={(v) => updateField('servicos', 0, 'adesivo_loja', v)}>
                  <SelectTrigger>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="sim">✅ Sim (colar adesivo)</SelectItem>
                    <SelectItem value="nao">❌ Não (sem adesivo)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>

            <div className="space-y-2">
              <Label className="flex items-center gap-2 font-semibold text-lg">
                <Wrench className="h-5 w-5" /> O que fazer n{VEHICLE_CAP === 'Moto' ? 'a moto' : 'o ' + VEHICLE_CAP.toLowerCase()}?
              </Label>
              <Textarea
                placeholder={VEHICLE_CAP === 'Carro' ? 'Trocar óleo, alinhamento, revisão freios, etc...' : 'Trocar óleo, alinhamento, revisão freios, etc...'}
                value={formData.servicos.o_que_fazer}
                onChange={(e) => updateField('servicos', 0, 'o_que_fazer', e.target.value)}
                rows={4}
                spellCheck
                lang="pt-BR"
                className="resize-vertical min-h-[120px]"
              />
              
              {/* Detected keywords alert */}
              {detectedKeywords.length > 0 && (
                <div className="mt-4 p-4 bg-amber-50 border border-amber-200 rounded-lg">
                  <div className="flex gap-2 items-start">
                    <AlertCircle className="h-5 w-5 text-amber-600 mt-0.5 flex-shrink-0" />
                    <div className="flex-1">
                      <p className="font-semibold text-amber-900">Palavras-chave detectadas:</p>
                      <div className="flex flex-wrap gap-2 mt-2">
                        {detectedKeywords.map((keyword) => (
                          <div key={keyword.id} className="bg-amber-100 text-amber-900 px-3 py-1 rounded-full text-sm">
                            <span className="font-medium">{keyword.keyword}</span>
                            <span className="text-xs ml-2">⏱️ {keyword.reminder_days}d</span>
                          </div>
                        ))}
                      </div>
                      <p className="text-xs text-amber-700 mt-2">
                        ℹ️ Lembretes automáticos serão criados para quando o cliente voltar à loja!
                      </p>
                    </div>
                  </div>
                </div>
              )}
            </div>
          </div>
        </TabsContent>
      </Tabs>

      <Button type="submit" className="w-full h-14 text-xl font-bold bg-gradient-to-r from-[#C1272D] to-red-600 hover:from-red-700 hover:to-red-800 text-white shadow-lg hover:shadow-xl transition-all duration-300" disabled={!isValid || isSubmitting}>
        {isSubmitting ? '⏳ Criando OS...' : '🚀 Finalizar OS'}
      </Button>
    </form>
  );
}
