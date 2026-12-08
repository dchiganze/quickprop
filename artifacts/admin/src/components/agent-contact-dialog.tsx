import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import {
  useUpdateAdminAgentContact,
  type AdminAgent,
} from '@workspace/api-client-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { useToast } from '@/hooks/use-toast';

type AgentContact = Pick<AdminAgent, 'id' | 'name' | 'email' | 'phone'>;

type AgentContactDialogProps = {
  open: boolean;
  agent: AgentContact | null;
  onOpenChange: (open: boolean) => void;
  onSaved: () => void;
};

function errorMessage(error: unknown) {
  if (typeof error === 'object' && error !== null && 'data' in error) {
    const data = (error as { data?: { error?: unknown } }).data;
    if (typeof data?.error === 'string') return data.error;
  }
  return 'Could not save the contact details. Please try again.';
}

export function AgentContactDialog({
  open,
  agent,
  onOpenChange,
  onSaved,
}: AgentContactDialogProps) {
  const { toast } = useToast();
  const updateAgentContact = useUpdateAdminAgentContact();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');

  useEffect(() => {
    if (!agent) return;
    setName(agent.name);
    setEmail(agent.email);
    setPhone(agent.phone ?? '');
  }, [agent]);

  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!agent) return;

    updateAgentContact.mutate({
      id: agent.id,
      data: {
        name: name.trim(),
        email: email.trim().toLowerCase(),
        phone: phone.trim() || null,
      },
    }, {
      onSuccess: () => {
        toast({ title: 'Agent details updated' });
        onOpenChange(false);
        onSaved();
      },
      onError: (error) => {
        toast({
          title: 'Contact details not saved',
          description: errorMessage(error),
          variant: 'destructive',
        });
      },
    });
  };

  return (
    <Dialog open={open} onOpenChange={(nextOpen) => {
      if (!updateAgentContact.isPending) onOpenChange(nextOpen);
    }}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Edit agent details</DialogTitle>
          <DialogDescription>
            Update the agent’s name, email, and phone. Email is used to sign in; the phone number is used for app SMS codes.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={submit} className="space-y-4">
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Name</span>
            <Input
              type="text"
              autoComplete="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={120}
              required
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Email</span>
            <Input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              maxLength={254}
              required
            />
          </label>
          <label className="block space-y-1.5">
            <span className="text-sm font-medium">Phone number</span>
            <Input
              type="tel"
              autoComplete="tel"
              value={phone}
              onChange={(event) => setPhone(event.target.value)}
              placeholder="+263 77 123 4567"
              maxLength={40}
            />
            <span className="block text-xs text-muted-foreground">
              Leave blank to remove the number. Enter an international number; Zimbabwe local numbers starting with 0 are accepted.
            </span>
          </label>
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <Button type="button" variant="outline" onClick={() => onOpenChange(false)} disabled={updateAgentContact.isPending}>
              Cancel
            </Button>
            <Button type="submit" disabled={updateAgentContact.isPending}>
              {updateAgentContact.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
              Save changes
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
