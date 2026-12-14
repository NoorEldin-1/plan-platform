<#import "template.ftl" as layout>
<#import "icons.ftl" as icons>
<#import "password-commons.ftl" as passwordCommons>
<@layout.registrationLayout art="forgot" icon="lock" displayMessage=!messagesPerField.existsError('password','password-confirm'); section>
    <#if section = "header">
        ${msg("plan.update.title")}
    <#elseif section = "subtitle">
        <p class="au-sub">${msg("plan.update.subtitle")}</p>
    <#elseif section = "form">
        <form id="kc-passwd-update-form" class="au-form" action="${url.loginAction}" method="post">
            <div class="field">
                <label for="password-new" class="label">${msg("passwordNew")}</label>
                <div class="au-pw" dir="ltr">
                    <input type="password" id="password-new" name="password-new" class="input" autofocus autocomplete="new-password"
                           aria-invalid="${messagesPerField.existsError('password','password-confirm')?c}" />
                    <button class="btn btn-ghost btn-icon btn-sm au-eye" type="button" aria-label="${msg('showPassword')}"
                            aria-controls="password-new" data-password-toggle
                            data-icon-show="plan-i plan-i-eye" data-icon-hide="plan-i plan-i-eye-off"
                            data-label-show="${msg('showPassword')}" data-label-hide="${msg('hidePassword')}">
                        <i class="plan-i plan-i-eye" aria-hidden="true"></i>
                    </button>
                </div>
                <#if messagesPerField.existsError('password')>
                    <span id="input-error-password" class="error-text" role="alert" aria-live="polite">
                        <@icons.icon "alert" 12/>${kcSanitize(messagesPerField.get('password'))?no_esc}
                    </span>
                </#if>
            </div>

            <div class="field">
                <label for="password-confirm" class="label">${msg("passwordConfirm")}</label>
                <div class="au-pw" dir="ltr">
                    <input type="password" id="password-confirm" name="password-confirm" class="input" autocomplete="new-password"
                           aria-invalid="${messagesPerField.existsError('password-confirm')?c}" />
                    <button class="btn btn-ghost btn-icon btn-sm au-eye" type="button" aria-label="${msg('showPassword')}"
                            aria-controls="password-confirm" data-password-toggle
                            data-icon-show="plan-i plan-i-eye" data-icon-hide="plan-i plan-i-eye-off"
                            data-label-show="${msg('showPassword')}" data-label-hide="${msg('hidePassword')}">
                        <i class="plan-i plan-i-eye" aria-hidden="true"></i>
                    </button>
                </div>
                <#if messagesPerField.existsError('password-confirm')>
                    <span id="input-error-password-confirm" class="error-text" role="alert" aria-live="polite">
                        <@icons.icon "alert" 12/>${kcSanitize(messagesPerField.get('password-confirm'))?no_esc}
                    </span>
                </#if>
            </div>

            <@passwordCommons.logoutOtherSessions/>

            <#if isAppInitiatedAction??>
                <div class="au-buttons row">
                    <button class="btn btn-dark btn-lg" type="submit">${msg("doSubmit")}</button>
                    <button class="btn btn-lg" type="submit" name="cancel-aia" value="true" formnovalidate>${msg("doCancel")}</button>
                </div>
            <#else>
                <button class="btn btn-dark btn-lg au-block" type="submit" id="kc-update-submit">${msg("plan.update.submit")}</button>
            </#if>
        </form>
    </#if>
</@layout.registrationLayout>
