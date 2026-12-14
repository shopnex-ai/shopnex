// Edit one of the shop's own emails: name, subject and Liquid body, with a live preview rendered by the server from the shop's
// latest order as the event (or a sample one) and a test send to yourself. The same editor and layout as the built-in notifications.
import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { LiquidEditor } from '@/components/admin/liquid-editor'
import { PageHeader } from '@/components/admin/page-header'
import { LoadError } from '@/components/not-found'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Skeleton } from '@/components/ui/skeleton'
import { orpc, type Outputs } from '@/lib/orpc'

type Template = Outputs['admin']['emailTemplates']['get']

const BACK = { to: '/admin/settings/notifications', label: 'Notifications' } as const

// What an email can use besides the event. `event` is what happened; its fields come from the API (below)
const VARIABLES: [string, string][] = [
  ['shop.name, shop.url, shop.logo_url, shop.currency', 'Your shop'],
  ['unsubscribe_url', 'Keep a link to it: people who opt out are not emailed again'],
]

function useDebounced<T>(value: T, ms: number) {
  const [debounced, setDebounced] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return debounced
}

export function CustomEmailEditor({ id }: { id: string }) {
  const { data, error } = useQuery(orpc.admin.emailTemplates.get.queryOptions({ input: { id } }))
  if (error) return <LoadError error={error} noun="Email" back={BACK} />
  if (!data) return <Skeleton className="h-96 w-full" />
  return <Editor template={data} />
}

function Editor({ template }: { template: Template }) {
  const queryClient = useQueryClient()
  const navigate = useNavigate()
  const [name, setName] = useState(template.name)
  const [subject, setSubject] = useState(template.subject)
  const [body, setBody] = useState(template.body)
  const [saved, setSaved] = useState({ name: template.name, subject: template.subject, body: template.body })
  const [line, setLine] = useState<number | null>(null)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  const update = useMutation(orpc.admin.emailTemplates.update.mutationOptions())
  const remove = useMutation(orpc.admin.emailTemplates.delete.mutationOptions())
  const test = useMutation(orpc.admin.emailTemplates.test.mutationOptions())

  const source = useDebounced({ subject, body }, 400)
  // The fields of an order event, which is what the preview uses: the same list the automation's conditions pick from
  const eventFields = useQuery(orpc.admin.automations.fields.queryOptions({ input: { trigger: 'order.created' } }))
  const preview = useQuery({
    ...orpc.admin.emailTemplates.preview.queryOptions({ input: source }),
    placeholderData: keepPreviousData,
  })

  const dirty = name !== saved.name || subject !== saved.subject || body !== saved.body

  const save = async () => {
    if (!dirty || update.isPending || name.trim() === '') return
    try {
      const next = await update.mutateAsync({ id: template.id, name, subject, body })
      queryClient.setQueryData(orpc.admin.emailTemplates.get.queryKey({ input: { id: template.id } }), next)
      void queryClient.invalidateQueries({ queryKey: orpc.admin.emailTemplates.list.queryKey() })
      setSaved({ name: next.name, subject: next.subject, body: next.body })
      toast.success('Email saved')
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not save')
    }
  }

  const sendTest = async () => {
    try {
      const { to } = await test.mutateAsync({ subject, body })
      toast.success(`Test email sent to ${to}`)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not send')
    }
  }

  const onDelete = async () => {
    try {
      await remove.mutateAsync({ id: template.id })
      await queryClient.invalidateQueries({ queryKey: orpc.admin.emailTemplates.key() })
      toast.success('Email deleted')
      await navigate(BACK)
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Could not delete')
    }
  }

  const problem = preview.data?.problem

  return (
    <>
      <PageHeader
        back={BACK}
        title={
          <span className="flex items-center gap-2">
            {saved.name}
            {dirty && <Badge variant="outline">Unsaved</Badge>}
          </span>
        }
        description="Sent by an automation. Pick it in a “Send an email” step."
        actions={
          <div className="flex flex-wrap gap-2">
            {confirmingDelete ? (
              <>
                <Button variant="ghost" onClick={() => setConfirmingDelete(false)}>
                  Keep it
                </Button>
                <Button variant="destructive" disabled={remove.isPending} onClick={() => void onDelete()}>
                  Delete for good
                </Button>
              </>
            ) : (
              <Button variant="ghost" onClick={() => setConfirmingDelete(true)}>
                Delete
              </Button>
            )}
            <Button variant="outline" disabled={test.isPending || Boolean(problem)} onClick={() => void sendTest()}>
              {test.isPending ? 'Sending…' : 'Send test to me'}
            </Button>
            <Button disabled={!dirty || update.isPending || name.trim() === ''} onClick={() => void save()}>
              {update.isPending ? 'Saving…' : 'Save'}
            </Button>
          </div>
        }
      />

      <Card>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="custom-email-name">Name</Label>
            <Input id="custom-email-name" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="space-y-2">
            <Label htmlFor="custom-email-subject">Subject</Label>
            <Input
              id="custom-email-subject"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="font-mono text-sm"
            />
          </div>
          <div className="space-y-2">
            <Label>Body (HTML)</Label>
            <div className="h-[28rem] overflow-hidden rounded-lg shadow-field focus-within:ring-3 focus-within:ring-ring/50">
              <LiquidEditor value={body} onChange={setBody} onSave={() => void save()} line={line} />
            </div>
          </div>
          {problem && (
            <p className="text-sm text-destructive">
              {problem.line ? (
                <button type="button" className="underline" onClick={() => setLine(problem.line)}>
                  Line {problem.line}
                </button>
              ) : null}
              {problem.line ? ': ' : ''}
              {problem.message}
            </p>
          )}
          <details className="text-sm">
            <summary className="cursor-pointer text-muted-foreground">Variables you can use</summary>
            <dl className="mt-2 grid gap-x-4 gap-y-1 sm:grid-cols-[auto_1fr]">
              {VARIABLES.map(([variable, description]) => (
                <div key={variable} className="contents">
                  <dt className="font-mono text-xs break-words">{variable}</dt>
                  <dd className="text-muted-foreground">{description}</dd>
                </div>
              ))}
            </dl>
            {eventFields.data && (
              <div className="mt-3">
                <div className="text-muted-foreground">
                  <code>event</code> is what happened. For an order it has (amounts are in cents, use{' '}
                  <code>| money</code>):
                </div>
                <div className="mt-1 flex flex-wrap gap-1">
                  {eventFields.data.map((f) => (
                    <code key={f.path} className="rounded border px-1.5 py-0.5 text-xs" title={f.type}>
                      event.{f.path}
                    </code>
                  ))}
                </div>
              </div>
            )}
            <p className="mt-2 text-muted-foreground">
              Output is HTML-escaped. Filters: <code>money</code>, <code>pluralize</code>, <code>newline_to_br</code>,
              and Liquid’s standard ones like <code>date</code> and <code>default</code>.
            </p>
          </details>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Preview</CardTitle>
          <CardDescription>
            {preview.data?.sample === false
              ? 'With your latest order as the event.'
              : 'With a sample order as the event.'}
            {preview.data?.subject ? (
              <>
                {' '}
                Subject: <span className="text-foreground">{preview.data.subject}</span>
              </>
            ) : null}
          </CardDescription>
        </CardHeader>
        <CardContent>
          {preview.data ? (
            // No scripts or same-origin access: the preview is only looked at
            <iframe
              title="Email preview"
              sandbox=""
              srcDoc={preview.data.html}
              className="h-[40rem] w-full rounded-lg bg-white shadow-field"
            />
          ) : preview.error ? (
            <p className="text-sm text-destructive">{preview.error.message}</p>
          ) : (
            <Skeleton className="h-96 w-full" />
          )}
        </CardContent>
      </Card>
    </>
  )
}
