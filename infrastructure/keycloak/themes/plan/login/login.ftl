<#import "template.ftl" as layout>
<#import "icons.ftl" as icons>
<#-- Password screen. The web app's /login sends the e-mail as login_hint, so the visitor lands here with it filled in. -->
<@layout.registrationLayout art="signin" icon="key" trouble=true displayMessage=!messagesPerField.existsError('username','password'); section>
    <#if section = "header">
        ${msg("plan.login.title")}
    <#elseif section = "subtitle">
        <p class="au-sub">${msg("plan.login.subtitle")}</p>
    <#elseif section = "form">
        <#assign hasError = messagesPerField.existsError('username','password')>
        <#-- "plan:reset" is the web app's "Forgot password?" marker (login_hint); plan.js forwards to the reset form. -->
        <#assign resetStart = ((login.username!'') == 'plan:reset')>
        <#assign hinted = !resetStart && (login.username!'')?has_content>
        <#if resetStart && realm.resetPasswordAllowed><div hidden data-plan-reset-start></div></#if>
        <div id="kc-form">
          <div id="kc-form-wrapper">
            <#if realm.password>
                <form id="kc-form-login" class="au-form" onsubmit="login.disabled = true; return true;" action="${url.loginAction}" method="post" novalidate>
                    <#if !usernameHidden??>
                        <div class="field">
                            <label for="username" class="label"><#if !realm.loginWithEmailAllowed>${msg("username")}<#elseif !realm.registrationEmailAsUsername>${msg("usernameOrEmail")}<#else>${msg("email")}</#if></label>
                            <input tabindex="1" id="username" class="input" name="username" value="<#if !resetStart>${(login.username!'')}</#if>" type="text" <#if !hinted>autofocus</#if> autocomplete="username"
                                   aria-invalid="${hasError?c}" dir="ltr" />
                        </div>
                    </#if>

                    <div class="field">
                        <label for="password" class="label">${msg("password")}</label>
                        <div class="au-pw" dir="ltr">
                            <input tabindex="2" id="password" class="input" name="password" type="password" autocomplete="current-password" <#if hinted || usernameHidden??>autofocus</#if>
                                   aria-invalid="${hasError?c}" <#if hasError>aria-describedby="input-error"</#if> />
                            <button class="btn btn-ghost btn-icon btn-sm au-eye" type="button" aria-label="${msg("showPassword")}"
                                    aria-controls="password" data-password-toggle tabindex="3"
                                    data-icon-show="plan-i plan-i-eye" data-icon-hide="plan-i plan-i-eye-off"
                                    data-label-show="${msg('showPassword')}" data-label-hide="${msg('hidePassword')}">
                                <i class="plan-i plan-i-eye" aria-hidden="true"></i>
                            </button>
                        </div>
                        <#if hasError>
                            <span id="input-error" class="error-text" role="alert" aria-live="polite">
                                <@icons.icon "alert" 12/>${kcSanitize(messagesPerField.getFirstError('username','password'))?no_esc}
                            </span>
                        </#if>
                    </div>

                    <#if realm.rememberMe && !usernameHidden??>
                        <label class="au-choice-label" for="rememberMe">
                            <input tabindex="4" id="rememberMe" name="rememberMe" type="checkbox" class="au-checkbox" <#if login.rememberMe??>checked</#if>> ${msg("rememberMe")}
                        </label>
                    </#if>

                    <input type="hidden" id="id-hidden-input" name="credentialId" <#if auth.selectedCredential?has_content>value="${auth.selectedCredential}"</#if>/>
                    <input tabindex="5" class="btn btn-dark btn-lg au-block" name="login" id="kc-login" type="submit" value="${msg("doLogIn")}"/>
                </form>

                <div class="row between wrap au-links">
                    <#if realm.resetPasswordAllowed>
                        <a tabindex="6" class="au-link-plain" id="kc-forgot-password" href="${url.loginResetCredentialsUrl}">${msg("doForgotPassword")}</a>
                    <#else>
                        <span></span>
                    </#if>
                    <#if realm.password && realm.registrationAllowed && !registrationDisabled??>
                        <span>${msg("plan.login.newTo")} <a tabindex="7" class="au-link-strong" id="kc-register" href="${url.registrationUrl}">${msg("plan.login.createAccount")}</a></span>
                    </#if>
                </div>
            </#if>
          </div>
        </div>
    <#elseif section = "socialProviders">
        <#if realm.password && social?? && social.providers?has_content>
            <div id="kc-social-providers" class="au-social-section">
                <div class="au-or"><span>${msg("identity-provider-login-label")}</span></div>
                <ul class="au-social">
                    <#list social.providers as p>
                        <li>
                            <a id="social-${p.alias}" class="btn au-block" href="${p.loginUrl}"><span>${p.displayName!}</span></a>
                        </li>
                    </#list>
                </ul>
            </div>
        </#if>
    </#if>
</@layout.registrationLayout>
