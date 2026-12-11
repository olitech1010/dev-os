import requests
from django.conf import settings
from django.http import JsonResponse


def upstream_status(request):
    response = requests.get(f"{settings.STATUS_API_URL}/health", timeout=5)
    return JsonResponse({"ok": response.ok})
