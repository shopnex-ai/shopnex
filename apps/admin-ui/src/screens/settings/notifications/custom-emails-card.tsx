// Settings → Notifications → Your own emails: emails the shop writes for automations to send. They are edited like the built-in
// ones (same editor, layout, preview and test send) and picked by name in an automation.
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link, useNavigate } from '@tanstack/react-router'
import { PlusIcon } from 'lucide-react'
import { useState } from 'react'
import { customTemplateCreateInput } from '@shopnex/email/contract'
import { FormError, TextField, setServerError, useZodForm } from '@/components/admin/form'
import { Button } from '@/components/ui/button'
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'
import { FieldGroup } from '@/components/ui/field'
import { Skeleton } from '@/components/ui/skeleton'
import { formatDateTime } from '@/lib/format'
import { orpc } from '@/lib/orpc'

export function CustomEmailsCard() {
  const { data, error } = useQuery(orpc.admin.emailTemplates.list.queryOptions())
  return (
    <Card>
      <CardHeader>
        <CardTitle>Your own emails</CardTitle>
        <CardDescription>
          Emails you write yourself, for{' '}
          <Link to="/admin/automations" className="underline">
            automations
          </Link>{' '}
          to send. They use the same layout as the notifications above.
        </CardDescription>
        <CardAction>
          <NewEmailDialog />
        </CardAction>
      </CardHeader>
      <CardContent>
        {data ? (
          data.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              None yet. Add one, then pick it in an automation&apos;s “Send an email” step.
            </p>
          ) : (
            <ul className="divide-y">
              {data.map((t) => (
                <li key={t.id} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0">
                  <div className="min-w-0 flex-1">
                    <div className="truncate font-medium">{t.name}</div>
                    <p className="truncate text-sm text-muted-foreground">
                      {t.subject} · <span className="tabular-nums">edited {formatDateTime(t.updatedAt)}</span>
                    </p>
                  </div>
                  <Button
                    variant="outline"
                    size="sm"
                    render={<Link to="/admin/settings/notifications/custom/$id" params={{ id: t.id }} />}
                  >
                    Edit
                  </Button>
                </li>
              ))}
            </ul>
          )
        ) : error ? (
          <p className="text-sm text-destructive">{error.message}</p>
        ) : (
          <Skeleton className="h-12 w-full" />
        )}
      </CardContent>
    </Card>
  )
}

const nameOnly = customTemplateCreateInput.pick({ name: true })

// Asks for a name, creates the email from the starter and opens it in the editor
function NewEmailDialog() {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [open, setOpen] = useState(false)
  const form = useZodForm(nameOnly, { defaultValues: { name: '' } })
  const create = useMutation(orpc.admin.emailTemplates.create.mutationOptions())

  const onSubmit = form.handleSubmit(async (values) => {
    try {
      const created = await create.mutateAsync(values)
      await queryClient.invalidateQueries({ queryKey: orpc.admin.emailTemplates.key() })
      setOpen(false)
      await navigate({ to: '/admin/settings/notifications/custom/$id', params: { id: created.id } })
    } catch (error) {
      setServerError(form, error)
    }
  })

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next)
        if (next) form.reset({ name: '' })
      }}
    >
      <DialogTrigger render={<Button variant="outline" size="sm" />}>
        <PlusIcon />
        New email
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>New email</DialogTitle>
          <DialogDescription>
            The name is only for you, to pick it in an automation. You write the email next.
          </DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} noValidate>
          <FieldGroup>
            <TextField
              control={form.control}
              name="name"
              label="Name"
              placeholder="Thank you for a big order"
              autoComplete="off"
            />
            <FormError form={form} />
            <Button type="submit" disabled={form.formState.isSubmitting}>
              {form.formState.isSubmitting ? 'Creating…' : 'Create and edit'}
            </Button>
          </FieldGroup>
        </form>
      </DialogContent>
    </Dialog>
  )
}
