#!/bin/sh
# Optional helper to select a project-local SDK without modifying global settings.
export DOTNET_CLI_HOME="$PWD/build/home" DOTNET_CLI_TELEMETRY_OPTOUT=1 DOTNET_NOLOGO=1
export DOTNET_GENERATE_ASPNET_CERTIFICATE=false NUGET_PACKAGES="$PWD/build/packages"
export DOTNET_ROOT="$PWD/build/dotnet"
export PATH="$DOTNET_ROOT:$PATH"
