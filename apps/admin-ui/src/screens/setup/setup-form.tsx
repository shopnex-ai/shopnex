import { useEffect } from 'react'
import { useNavigate, useRouter } from '@tanstack/react-router'
import { MIN_PASSWORD, setupInput } from '@shopnex/auth/contract'
import { authClient } from '@shopnex/auth/client'
import { FormError, TextField, useZodForm } from '@/components/admin/form'
import { Button } from '@/components/ui/button'
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card'
import { Field, FieldGroup } from '@/components/ui/field'
import { clearAdminContext } from '@/lib/admin-context'
import { runSetup } from './actions'

export function SetupForm({ importUrl, tokenRequired }: { importUrl?: string; tokenRequired?: boolean }) {
  const navigate = useNavigate()
  const router = useRouter()
  const form = useZodForm(setupInput, {
    defaultValues: { email: '', password: '', token: '' },
  })

  // /admin/setup#token=…: the installer prints this link. A fragment is never sent to the server, so the token stays
  // out of access logs and Referer headers; it fills the field and is taken off the address bar.
  const { setValue } = form
  useEffect(() => {
    const token = new URLSearchParams(window.location.hash.slice(1)).get('token')
    if (!token) return
    setValue('token', token.slice(0, 200))
    window.history.replaceState(null, '', window.location.pathname + window.location.search)
  }, [setValue])

  const onSubmit = form.handleSubmit(async (values) => {
    const { error } = await runSetup({ data: values })
    if (error) {
      form.setError('root', { message: error })
      return
    }
    const signIn = await authClient.signIn.email({ email: values.email, password: values.password })
    // The account exists either way; worst case they sign in by hand
    clearAdminContext(router)
    if (signIn.error) await navigate({ to: '/admin/login', replace: true })
    // Came to import a store: bring it across first, like after signing up
    else if (importUrl) await navigate({ to: '/admin/import', search: { url: importUrl }, replace: true })
    else await navigate({ to: '/admin/welcome', replace: true })
    await router.invalidate()
  })

  return (
    <Card>
      <CardHeader>
        <CardTitle>Welcome to ShopNex</CardTitle>
        <CardDescription>Create the owner account. Next you'll name your shop and pick its currency.</CardDescription>
      </CardHeader>
      <CardContent>
        <form onSubmit={onSubmit} noValidate>
          <FieldGroup>
            <TextField control={form.control} name="email" label="Email" type="email" autoComplete="email" autoFocus />
            <TextField
              control={form.control}
              name="password"
              label="Password"
              type="password"
              autoComplete="new-password"
              description={`At least ${MIN_PASSWORD} characters.`}
            />
            {tokenRequired && (
              <TextField
                control={form.control}
                name="token"
                label="Setup token"
                autoComplete="off"
                description="Shown when you connected to the server, and set as SETUP_TOKEN in its .env."
              />
            )}
            <FormError form={form} />
            <Field>
              <Button data-ph-capture="setup-account" type="submit" disabled={form.formState.isSubmitting}>
                {form.formState.isSubmitting ? 'Setting up…' : 'Create account'}
              </Button>
            </Field>
          </FieldGroup>
        </form>
      </CardContent>
    </Card>
  )
}
