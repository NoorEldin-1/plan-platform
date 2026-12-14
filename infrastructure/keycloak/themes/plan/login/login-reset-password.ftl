<#import "template.ftl" as layout>
<#import "icons.ftl" as icons>
<@layout.registrationLayout art="forgot" icon="key" displayMessage=!messagesPerField.existsError('username'); section>
    <#if section = "header">
        ${msg("emailForgotTitle")}
    <#elseif section = "subtitle">
        <p class="au-sub"><#if realm.duplicateEmailsAllowed>${msg("emailInstructionUsername")}<#else>${msg("emailInstruction")}</#if></p>
    <#elseif section = "form">
        <form id="kc-reset-password-form" class="au-form" action="${url.loginAction}" method="post" novalidate>
            <div class="field">
                <label for="username" class="label"><#if !realm.loginWithEmailAllowed>${msg("username")}<#elseif !realm.registrationEmailAsUsername>${msg("usernameOrEmail")}<#else>${msg("email")}</#if></label>
                <input type="text" id="username" name="username" class="input" autofocus autocomplete="username" inputmode="email" placeholder="name@company.com"
                       value="<#if (auth.attemptedUsername!'') != 'plan:reset'>${(auth.attemptedUsername!'')}</#if>" aria-invalid="${messagesPerField.existsError('username')?c}" dir="ltr"
                       <#if messagesPerField.existsError('username')>aria-describedby="input-error-username"</#if> />
                <#if messagesPerField.existsError('username')>
                    <span id="input-error-username" class="error-text" role="alert" aria-live="polite">
                        <@icons.icon "alert" 12/>${kcSanitize(messagesPerField.get('username'))?no_esc}
                    </span>
                </#if>
            </div>
            <button class="btn btn-dark btn-lg au-block" type="submit" id="kc-reset-submit">${msg("plan.reset.submit")}<@icons.icon "arrowRight" 16 true/></button>
        </form>
        <p class="au-foot"><a class="au-link" id="kc-back-to-login" href="${url.loginUrl}"><@icons.icon "chevLeft" 12 true/> ${msg("plan.reset.back")}</a></p>
    </#if>
</@layout.registrationLayout>
